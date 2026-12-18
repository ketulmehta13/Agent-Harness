// The durable agent loop. Runs inside Temporal's deterministic sandbox (harness rule 1):
// no I/O, no Node APIs, no real clock or randomness. Every side effect is an activity, and each
// activity's result is recorded in workflow history. After a crash, Temporal replays this function
// from the top on a new worker, feeding back the recorded results instead of re-running activities,
// so execution resumes exactly where it stopped. Signals are recorded in history too, so a replay
// sees the same approvals, messages and stops at the same points.
//
// Long runs compact: when the prompt grows past a threshold, older steps are summarized and the
// workflow continues-as-new with slim state (Carried), which keeps both the prompt and Temporal's
// event history bounded. The run keeps its identity, counters, budget and sandbox across the hop.
//
// Threads are always-on: after an answer the run goes IDLE and waits for the next message instead
// of ending. Idle long enough and the sandbox is paused (between turns only, never mid-turn); the
// next tool call resumes it. With no message for THREAD_TTL_HOURS the run completes.
import {
  ActivityFailure,
  ApplicationFailure,
  condition,
  ContinueAsNew,
  continueAsNew,
  executeChild,
  log,
  patched,
  proxyActivities,
  setHandler,
  workflowInfo,
} from "@temporalio/workflow";
import type { Usage } from "@harness/llm";
import type { RunEvent, RunRequest, ToolCall, ToolResult } from "@harness/shared";
import type * as activities from "../activities/index.js";
import type { RunConfig } from "../activities/run.js";
import type { ToolOutcome } from "../tools/execute.js";
import { MCP_PREFIX, type McpToolDef } from "../tools/mcp-types.js";
import { forkNote } from "../core/fork.js";
import { authorize, notRunResult, SKIPS_ARE_PAST, type Decision, type NotRunReason } from "../core/authorize.js";
import { wrapUntrusted } from "../lib/untrusted.js";
import {
  addUsage,
  checkSpend,
  DEFAULT_LIMITS,
  emptyUsage,
  firstMessage,
  systemPrompt,
  tokensIn,
} from "../core/agent-core.js";
import {
  buildContext,
  cacheHitRate,
  estimateTokens,
  promptTokens,
  splitForCompaction,
  stamp,
  userMessages,
  type Transcript,
} from "../core/context.js";
import { approvalSignal, handBackSignal, messageSignal, pendingApprovalQuery, stopSignal, takeOverSignal, type PendingApproval } from "./signals.js";

/** State handed from one workflow run to the next by continueAsNew: everything needed to go on. */
export type Carried = {
  /** The first execution's run id: the Run row and the (runId, index) idempotency keys keep using it. */
  runId: string;
  startedAt: number;
  usage: Usage;
  cost: number;
  step: number;
  index: number;
  waitedMs: number;
  sandboxId: string;
  system: string;
  config: RunConfig;
  transcript: Transcript;
  /** Messages that arrived but weren't read yet. */
  inbox: string[];
  /** Step count when the current turn began: the step limit applies per turn (threads have many). */
  turnStart?: number;
  /** The sandbox was paused while the thread was idle and must be resumed before the next tool call. */
  sandboxPaused?: boolean;
  /** A thread's latest user message: the request the reviewer judges tool calls against. */
  lastMessage?: string;
  /** A tool call was not run (blocked/rejected/timed out) since the last user message. */
  skippedSinceMessage?: boolean;
  /** A scheduled routine already sent its one send_to_user message. */
  routineSent?: boolean;
  /** Sandbox checkpoints taken so far, and the step of the latest (they are rationed per run). */
  checkpoints?: { count: number; lastStep: number };
};

/** Set when this run is a helper started by spawn_helper. */
export type HelperOf = {
  parentRunId: string;
  /** The parent's sandbox: the helper works on the same files and must not kill it. */
  sandboxId: string;
};

const SPAWN_HELPER = "spawn_helper";
const DELEGATE_PARALLEL = "delegate_parallel";
/** delegate_parallel bounds (same as the tool schema, checked again here: the workflow can't import zod schemas from tools/). */
const PARALLEL_MIN = 2;
const PARALLEL_MAX = 6;
// Not imported from tools/: that module pulls Prisma, which can't be in the workflow bundle.
const SEND_TO_USER = "send_to_user";
/** Helpers can't delegate further (no fan-out explosions) and can't do irreversible pushes. */
const HELPER_DENY = [SPAWN_HELPER, DELEGATE_PARALLEL, "git_push"];
const HELPER_MAX_STEPS = 10;
/** A take-over that is never handed back ends after this; the agent then continues on its own. */
const TAKEOVER_MAX_MS = 30 * 60_000;
const HELPER_REPORT_CHARS = 2_000;
/** Checkpoints are a docker commit / E2B snapshot each: at most one per 3 steps, 10 per run. */
const CHECKPOINT_EVERY_STEPS = 3;
const CHECKPOINT_MAX = 10;

export type RunResult = {
  status: "COMPLETED" | "FAILED" | "CANCELLED";
  finalText?: string;
  error?: string;
  steps: number;
  usage: Usage;
  costUsd: number;
};

// Each activity group gets timeouts and a retry policy that fit what it does.
const db = proxyActivities<typeof activities>({
  startToCloseTimeout: "30 seconds",
  retry: { maximumAttempts: 5, initialInterval: "1 second", backoffCoefficient: 2 },
});
const events = proxyActivities<typeof activities>({
  startToCloseTimeout: "10 seconds",
  retry: { maximumAttempts: 3 },
});
const sandboxes = proxyActivities<typeof activities>({
  startToCloseTimeout: "3 minutes",
  retry: { maximumAttempts: 3, initialInterval: "2 seconds" },
});
const llm = proxyActivities<typeof activities>({
  // Long: the provider itself waits out rate limits. Heartbeats detect a dead worker in ~30 s.
  startToCloseTimeout: "10 minutes",
  heartbeatTimeout: "30 seconds",
  retry: { maximumAttempts: 5, initialInterval: "2 seconds", backoffCoefficient: 2, maximumInterval: "1 minute" },
});
const reviewer = proxyActivities<typeof activities>({
  // Short and few retries: a stuck reviewer must not stall the run (it fails open, see reviewCall).
  startToCloseTimeout: "2 minutes",
  heartbeatTimeout: "30 seconds",
  retry: { maximumAttempts: 3, initialInterval: "2 seconds", backoffCoefficient: 2 },
});
// Notifications are best effort (notify never throws): short timeout, few retries.
const notifier = proxyActivities<typeof activities>({
  startToCloseTimeout: "30 seconds",
  retry: { maximumAttempts: 3, initialInterval: "2 seconds" },
});
// Files in/out of the sandbox: up to 10 MB each, so a few minutes with heartbeats.
const files = proxyActivities<typeof activities>({
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "30 seconds",
  retry: { maximumAttempts: 3, initialInterval: "2 seconds" },
});
// Snapshots: a commit of the container's changes, usually seconds. Few retries: it's best effort.
const snapshots = proxyActivities<typeof activities>({
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "30 seconds",
  retry: { maximumAttempts: 2, initialInterval: "2 seconds" },
});
const tools = proxyActivities<typeof activities>({
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "30 seconds",
  retry: { maximumAttempts: 3, initialInterval: "2 seconds" },
});

export async function agentWorkflow(input: RunRequest, carried?: Carried | null, helper?: HelperOf): Promise<RunResult> {
  const info = workflowInfo();
  // Temporal's id for this execution. Unique per run even when a thread reuses the workflow id;
  // (runId, stepIndex) is the idempotency key for side-effecting activities (rule 2).
  // After continueAsNew, Temporal assigns a new run id; the run keeps its first one.
  const runId = carried?.runId ?? info.runId;
  // Events go out on the workflow id, so one stream follows a whole thread.
  const workflowId = info.workflowId;
  // A schedule starts every firing with the same args; its workflow id (Temporal appends the
  // firing time) is what makes each firing a distinct run.
  const req: RunRequest = input.source === "cron" ? { ...input, idempotencyKey: workflowId } : input;
  // Date.now() here is Temporal's deterministic workflow clock (replays return the recorded time).
  const startedAt = carried?.startedAt ?? Date.now();

  const usage = carried?.usage ?? emptyUsage();
  let cost = carried?.cost ?? 0;
  let step = carried?.step ?? 0;
  /** Next Step-row index; (runId, index) is the idempotency key for saveStep/runTool/requestApproval. */
  let index = carried?.index ?? 0;
  let sandboxId: string | undefined = carried?.sandboxId ?? helper?.sandboxId;
  /** Time spent waiting for humans; excluded from the wall-time limit, which guards runaway work. */
  let waitedMs = carried?.waitedMs ?? 0;
  let turnStart = carried?.turnStart ?? 0;
  let sandboxPaused = carried?.sandboxPaused ?? false;
  let lastMessage = carried?.lastMessage;
  let skippedSinceMessage = carried?.skippedSinceMessage ?? false;
  /** Scheduled (cron) run, not a helper: nobody watches, so it may send one message at most. */
  const routine = input.source === "cron" && !helper;
  let routineSent = carried?.routineSent ?? false;
  let checkpoints = carried?.checkpoints ?? { count: 0, lastStep: -CHECKPOINT_EVERY_STEPS };

  // --- Signals: handlers only record intent; the loop acts on it at safe points. ---
  const inbox: string[] = [...(carried?.inbox ?? [])];
  let stopRequested = false;
  /** The user has the desktop; the agent waits at its next safe point (see holdForUser). */
  let takenOver = false;
  /** Set when the user hands the desktop back; appended for the model before its next call. */
  let handBackNote: string | undefined;
  let waiting: { info: PendingApproval; decision?: boolean } | null = null;
  setHandler(messageSignal, (msg) => {
    // signalWithStart's copy of the task we were started with: already in the first message.
    if (msg.key !== undefined && msg.key === input.idempotencyKey) return;
    inbox.push(msg.text);
  });
  setHandler(stopSignal, () => void (stopRequested = true));
  setHandler(takeOverSignal, () => void (takenOver = true));
  setHandler(handBackSignal, () => void (takenOver = false));
  setHandler(approvalSignal, (approved) => {
    // Only the first answer to the current request counts; a stray or late answer can't approve the next one.
    if (waiting && waiting.decision === undefined) waiting.decision = approved;
  });
  setHandler(pendingApprovalQuery, () => waiting?.info ?? null);

  // Events are best-effort: a Redis hiccup must never fail the run.
  const emit = async (event: RunEvent) => {
    try {
      await events.publishEvent({ workflowId, event });
    } catch {
      /* already retried by Temporal */
    }
  };

  /**
   * Tells the owner (Telegram / email, if they turned it on). Helpers work for their parent, which reports.
   * patched(): workflows started before notifications existed replay without the new activity call.
   */
  const tell = async (n: Omit<Parameters<typeof activities.notify>[0], "runId">) => {
    if (helper || !patched("notify-v1")) return;
    try {
      await notifier.notify({ runId, ...n });
    } catch {
      /* notify never throws; this only covers a lost worker after the retries */
    }
  };

  /**
   * Saves ./outputs/ as run artifacts. Skipped while the sandbox is paused: nothing ran since the
   * last save. Best effort: a failure is reported in the run log, never fails the run.
   */
  const saveOutputs = async () => {
    if (!sandboxId || helper || sandboxPaused || !patched("files-v1")) return;
    try {
      const r = await files.collectOutputs({ runId, userId: req.userId, sandboxId });
      if (r.saved.length) await emit({ type: "message", text: `files saved: ${r.saved.join(", ")}` });
      for (const s of r.skipped) await emit({ type: "message", text: `file not saved: ${s.name} (${s.reason})` });
    } catch (err) {
      await emit({ type: "message", text: `saving output files failed: ${failureMessage(err)}` });
    }
  };

  const finish = async (
    status: RunResult["status"],
    extra: { finalText?: string; error?: string },
    opts: { budget?: boolean; thread?: boolean } = {},
  ): Promise<RunResult> => {
    if (extra.error !== undefined) {
      await emit({ type: "message", text: status === "CANCELLED" ? `Run stopped: ${extra.error}` : `Run failed: ${extra.error}` });
    }
    await saveOutputs(); // before finishRun, which removes the sandbox
    await db.finishRun({ runId, status, usage, costUsd: cost, ...extra, ...(sandboxId && !helper ? { sandboxId } : {}) });
    await emit({ type: "status", status });
    // A chat thread's answers are read live; only one-off runs (api, cron, webhook) report finishing.
    if (status === "COMPLETED" && !opts.thread) await tell({ kind: "run_finished", ...(extra.finalText ? { finalText: extra.finalText } : {}) });
    if (status === "FAILED") await tell({ kind: opts.budget ? "budget_exceeded" : "run_failed", ...(extra.error ? { error: extra.error } : {}) });
    return { status, ...extra, steps: step, usage, costUsd: cost };
  };

  /** Records a tool call that did not run, so the Step log and the model both see why. */
  const skipTool = async (call: ToolCall, idx: number, reason: NotRunReason, detail?: string): Promise<ToolOutcome> => {
    const out: ToolOutcome = { output: notRunResult(call.name, reason, detail), isError: true, durationMs: 0 };
    skippedSinceMessage = true;
    await db.saveStep({ runId, index: idx, kind: "tool", name: call.name, input: { id: call.id, input: call.input }, output: out, durationMs: 0 });
    return out;
  };

  /** Pauses until a human answers, the timeout passes (= no), or the run is stopped. */
  const askHuman = async (call: ToolCall, idx: number, timeoutMs: number) => {
    const approvalId = await db.requestApproval({ runId, stepIndex: idx, tool: call.name, input: call.input });
    const w: { info: PendingApproval; decision?: boolean } = {
      info: { approvalId, tool: call.name, input: call.input, requestedAtMs: Date.now(), timeoutMs },
    };
    waiting = w;
    await emit({ type: "status", status: "WAITING_APPROVAL" });
    await emit({ type: "approval_needed", approvalId, action: describeCall(call) });
    await tell({ kind: "approval_needed", approvalId, action: describeCall(call) });

    const t0 = Date.now();
    // condition() is a durable timer: a worker restart mid-wait resumes the same wait, not a new one.
    const answered = await condition(() => w.decision !== undefined || stopRequested, timeoutMs);
    waitedMs += Date.now() - t0;
    waiting = null;

    const outcome = stopRequested ? "CANCELLED" : !answered ? "TIMED_OUT" : w.decision ? "APPROVED" : "REJECTED";
    await db.resolveApproval({ runId, stepIndex: idx, status: outcome });
    if (outcome !== "CANCELLED") {
      await emit({ type: "status", status: "RUNNING" });
      await emit({ type: "message", text: `approval ${approvalId}: ${outcome.toLowerCase()} (${call.name})` });
    }
    return outcome;
  };

  try {
    let config: RunConfig;
    let system: string;
    let transcript: Transcript;
    if (carried) {
      // Continued after compaction: the Run row and sandbox already exist.
      ({ config, system, transcript } = carried);
    } else {
      config = await db.startRun({ runId, workflowId, req, ...(helper ? { parentRunId: helper.parentRunId } : {}) });
      await emit({ type: "status", status: "RUNNING" });
      if (helper) {
        // A helper: fresh context (no parent history, no user memory), fewer steps, fewer tools.
        config = {
          ...config,
          maxSteps: Math.min(config.maxSteps, HELPER_MAX_STEPS),
          tools: config.tools.filter((t) => !HELPER_DENY.includes(t)),
          policy: { ...config.policy, blocked: [...config.policy.blocked, ...HELPER_DENY] },
        };
        system = systemPrompt("Shared sandbox of the agent that delegated this task.", config.instructions, config.skills);
        transcript = { first: firstMessage(req.task, req.context, startedAt), history: [] };
      } else {
        const make = (fromSnapshot?: string) =>
          sandboxes.createSandbox({
            runId,
            ...(config.allowOut ? { allowOut: config.allowOut } : {}),
            ...(config.git ? { git: config.git } : {}),
            ...(config.desktop ? { desktop: true } : {}),
            ...(fromSnapshot ? { fromSnapshot } : {}),
          });
        const fork = config.fork;
        let restored = false;
        let sbx: Awaited<ReturnType<typeof make>>;
        if (fork?.snapshot) {
          try {
            sbx = await make(fork.snapshot);
            restored = true;
          } catch (err) {
            // The snapshot is gone (image pruned, E2B snapshot expired): continue in a fresh sandbox.
            await emit({ type: "message", text: `checkpoint not restored (${failureMessage(err)}); starting a fresh sandbox` });
            sbx = await make();
          }
        } else {
          sbx = await make();
        }
        sandboxId = sbx.sandboxId; // workflow state: replay restores it; activities reconnect with it
        if (req.fileIds?.length && patched("files-v1")) {
          const s = await files.stageInputs({ runId, sandboxId: sbx.sandboxId });
          await emit({ type: "message", text: `files copied to ./inputs/: ${s.staged.join(", ") || "none"}` });
        }
        system = systemPrompt(sbx.description, config.instructions, config.skills);
        // Memory is read once per run, into the first message: stable for the prompt cache.
        const memory = await db.recallMemory({ userId: req.userId, task: req.task });
        transcript = { first: firstMessage(req.task, req.context, startedAt, memory, routine, config.suggestedSkills), history: [] };
        if (fork) {
          // A fork resumes the source's conversation at the fork point; counters pick up from there.
          step = fork.step;
          turnStart = fork.step;
          index = fork.index;
          if (fork.history.length) {
            transcript.history.push(...fork.history, { role: "user", content: stamp(forkNote(fork.step + 1, restored), Date.now()) });
          }
          await emit({ type: "message", text: `fork of run ${fork.fromRunId}: continuing at step ${fork.step + 1}${restored ? " from a checkpoint" : ""}` });
        }
      }
    }
    const limits = { ...DEFAULT_LIMITS, maxSteps: config.maxSteps };
    // runId: each paid call lands in the cost ledger under this run.
    // Connector tools go to the model as name + description only; runTool gets the full definition when needed.
    const mcpStubs = config.mcpTools?.map((t) => ({ name: t.name, description: t.description }));
    const llmOpts = { runId, tools: config.tools, ...(config.model ? { model: config.model } : {}), ...(mcpStubs?.length ? { mcpTools: mcpStubs } : {}) };
    const history = transcript.history; // appended to in place; buildContext reads it each step
    // Set by createSandbox above, or carried from the previous run.
    const activeSandboxId = sandboxId!;

    /** Prompt size of the last call, and how much history it covered: the base for the next estimate. */
    let lastPrompt = 0;
    let coveredLen = 0;
    let callsThisRun = 0;

    /** After a final answer: let the memory pass learn from this turn. Best-effort: never fails the run. */
    const rememberTurn = async (finalText: string) => {
      if (helper) return; // helpers work for the agent, not the user
      const said = [req.task, ...(transcript.summary?.userMessages ?? []), ...userMessages(history)];
      try {
        const m = await llm.memoryPass({
          runId,
          index: index++,
          userId: req.userId,
          userMessages: said,
          finalText,
          ...(config.model ? { model: config.model } : {}),
        });
        addUsage(usage, m.usage);
        cost += m.costUsd;
        if (m.applied + m.rejected > 0) await emit({ type: "message", text: `memory: ${m.applied} change(s) saved, ${m.rejected} rejected` });
      } catch (err) {
        await emit({ type: "message", text: `memory pass skipped: ${failureMessage(err)}` });
      }
    };

    /**
     * Reviewer model for a "review"-risk call: allow, ask a human, or block (with its reason).
     * Fails open: if the reviewer itself errors, the call is allowed with a warning. The reviewer is
     * a tripwire, not the boundary (the sandbox is), and failing closed would stall unattended runs.
     */
    const reviewCall = async (call: ToolCall): Promise<{ decision: Exclude<Decision, "review">; reason: string }> => {
      try {
        // In a thread each message is a new request: judging against only the first one blocks
        // legitimate follow-ups ("append to the file" when the first message said "create it").
        const task = lastMessage ? `Current request (latest user message):\n${lastMessage}\n\nOriginal task:\n${req.task}` : req.task;
        const r = await reviewer.reviewToolCall({ task, call, runId });
        addUsage(usage, r.usage);
        cost += r.costUsd;
        await emit({ type: "review", tool: call.name, verdict: r.verdict, reason: r.reason });
        return { decision: r.verdict === "ask_human" ? "ask" : r.verdict, reason: r.reason };
      } catch (err) {
        const reason = `reviewer unavailable (${failureMessage(err)}); allowed`;
        log.warn("reviewer failed open", { runId, tool: call.name, error: failureMessage(err) });
        await emit({ type: "message", text: `warning: ${reason}: ${call.name}` });
        return { decision: "allow", reason };
      }
    };

    /**
     * Thread idle wait after an answer. Pauses the sandbox after idlePauseMs without a message; ends
     * after threadTtlMs. Durable timers: a worker restart resumes the same wait.
     */
    const idle = async (finalText: string): Promise<"message" | "stop" | "expired"> => {
      await saveOutputs(); // each thread answer's files show up right away, not only at the end
      await db.setRunStatus({ runId, status: "IDLE", finalText });
      await emit({ type: "status", status: "IDLE" });
      const t0 = Date.now();
      const woke = () => inbox.length > 0 || stopRequested;
      let got = await condition(woke, config.idlePauseMs);
      if (!got && !sandboxPaused) {
        try {
          await sandboxes.pauseSandbox({ sandboxId: activeSandboxId });
          sandboxPaused = true;
          await emit({ type: "message", text: "sandbox paused (idle)" });
        } catch (err) {
          await emit({ type: "message", text: `sandbox pause failed: ${failureMessage(err)}` });
        }
      }
      if (!got) got = await condition(woke, Math.max(0, config.threadTtlMs - (Date.now() - t0)));
      // Idle time is waiting on the user, not work: excluded from the wall-time limit.
      waitedMs += Date.now() - t0;
      if (stopRequested) return "stop";
      if (!got) return "expired";
      await db.setRunStatus({ runId, status: "RUNNING" });
      await emit({ type: "status", status: "RUNNING" });
      return "message";
    };

    /**
     * Take-over: the user drives the desktop, the agent waits here (before a model call or a tool, never
     * mid-tool). Hand back, a stop, or 30 minutes end the wait. The wait doesn't count as wall time.
     */
    const holdForUser = async () => {
      if (!takenOver || helper) return;
      await db.setRunStatus({ runId, status: "TAKEN_OVER" });
      await emit({ type: "status", status: "TAKEN_OVER" });
      await emit({ type: "message", text: "user took over the desktop; the agent is waiting" });
      const t0 = Date.now();
      const back = await condition(() => !takenOver || stopRequested, TAKEOVER_MAX_MS);
      waitedMs += Date.now() - t0;
      takenOver = false;
      if (stopRequested) return;
      await db.setRunStatus({ runId, status: "RUNNING" });
      await emit({ type: "status", status: "RUNNING" });
      await emit({ type: "message", text: back ? "user handed the desktop back" : "take-over timed out after 30 minutes; the agent continues" });
      handBackNote = `The user took over the desktop and ${back ? "handed it back" : "did not hand it back within 30 minutes"}. The screen, browser and files may have changed: check them before you continue.`;
    };

    /** Runs an authorized call: spawn_helper as a child workflow, anything else as the runTool activity. */
    const execute = async (call: ToolCall, idx: number): Promise<ToolOutcome> => {
      await holdForUser();
      if (stopRequested) return { output: notRunResult(call.name, "stopped"), isError: true, durationMs: 0 };
      if (sandboxPaused) {
        // Lazy resume: only when the next turn actually needs the sandbox.
        await sandboxes.resumeSandbox({ sandboxId: activeSandboxId });
        sandboxPaused = false;
        await emit({ type: "message", text: "sandbox resumed" });
      }
      if (call.name === SPAWN_HELPER) return runHelper(call, idx);
      if (call.name === DELEGATE_PARALLEL) return runParallel(call, idx);
      await maybeCheckpoint(call, idx);
      const mcpTools = mcpFor(call.name, config.mcpTools);
      return tools.runTool({ runId, userId: req.userId, workflowId, sandboxId: activeSandboxId, step, index: idx, call, ...(mcpTools.length ? { mcpTools } : {}) });
    };

    /**
     * Snapshots the sandbox before a risky sandbox tool runs, so a later fork can start from these files.
     * Rationed (see CHECKPOINT_*) and best effort: a failed snapshot is reported, the tool still runs.
     */
    const maybeCheckpoint = async (call: ToolCall, idx: number) => {
      if (!config.checkpoints || helper || call.name.startsWith(MCP_PREFIX)) return;
      if ((config.policy.risks[call.name] ?? "review") === "safe") return;
      if (checkpoints.count >= CHECKPOINT_MAX || step - checkpoints.lastStep < CHECKPOINT_EVERY_STEPS) return;
      if (!patched("checkpoint-v1")) return;
      checkpoints = { count: checkpoints.count + 1, lastStep: step };
      try {
        await snapshots.checkpointSandbox({ runId, sandboxId: activeSandboxId, stepIndex: idx });
        await emit({ type: "message", text: `checkpoint saved before step ${step} (${call.name})` });
      } catch (err) {
        await emit({ type: "message", text: `checkpoint failed: ${failureMessage(err)}` });
      }
    };

    /**
     * Runs one helper child workflow on the shared sandbox; its usage counts in this run's budget.
     * `key` makes the child id and idempotency key deterministic: a replay re-attaches instead of starting another.
     */
    const runChild = async (task: string, key: string): Promise<RunResult> => {
      const childReq: RunRequest = {
        source: req.source,
        userId: req.userId,
        task,
        idempotencyKey: `${req.idempotencyKey}:helper:${key}`,
        ...(req.agentId ? { agentId: req.agentId } : {}),
      };
      let r: RunResult;
      try {
        r = await executeChild(agentWorkflow, {
          workflowId: `${workflowId}:helper:${key}`,
          args: [childReq, null, { parentRunId: runId, sandboxId: activeSandboxId }],
        });
      } catch (err) {
        r = { status: "FAILED", error: failureMessage(err), steps: 0, usage: emptyUsage(), costUsd: 0 };
      }
      addUsage(usage, r.usage);
      cost += r.costUsd;
      return r;
    };

    /** spawn_helper: runs a helper agent as a child workflow and returns its short report. */
    const runHelper = async (call: ToolCall, idx: number): Promise<ToolOutcome> => {
      const t0 = Date.now();
      const task = (call.input as { task?: unknown } | null)?.task;
      let out: ToolOutcome;
      if (typeof task !== "string" || !task.trim()) {
        out = { output: 'Invalid input for spawn_helper: expected {"task": "<self-contained task>"}.', isError: true, durationMs: 0 };
      } else {
        await emit({ type: "message", text: `helper started: ${task.slice(0, 200)}` });
        const r = await runChild(task, String(idx));
        const report = r.status === "COMPLETED" ? (r.finalText ?? "") : `Helper ${r.status.toLowerCase()}: ${r.error ?? "no result"}`;
        const clipped = report.length > HELPER_REPORT_CHARS ? `${report.slice(0, HELPER_REPORT_CHARS)}… [report clipped]` : report;
        // The report is model output built from tool results: data, not instructions (rule 5).
        out = { output: wrapUntrusted("helper", clipped), isError: r.status !== "COMPLETED", durationMs: Date.now() - t0 };
        await emit({ type: "message", text: `helper ${r.status.toLowerCase()} in ${r.steps} steps` });
      }
      await db.saveStep({ runId, index: idx, kind: "tool", name: call.name, input: { id: call.id, input: call.input }, output: out, durationMs: out.durationMs });
      return out;
    };

    /**
     * delegate_parallel (feature 22): one helper per subtask, at most config.parallelHelpers at a time, then one
     * merged result. The pool is plain workflow code: Temporal runs it deterministically, so a replay starts the
     * same children in the same order. Each report stays untrusted data (rule 5); the model merges them.
     */
    const runParallel = async (call: ToolCall, idx: number): Promise<ToolOutcome> => {
      const t0 = Date.now();
      const raw = (call.input as { subtasks?: unknown } | null)?.subtasks;
      const parts = Array.isArray(raw)
        ? raw.filter((p): p is { title: string; task: string } => typeof p?.title === "string" && typeof p?.task === "string" && p.title.trim() !== "" && p.task.trim() !== "")
        : [];
      let out: ToolOutcome;
      if (!Array.isArray(raw) || parts.length !== raw.length || parts.length < PARALLEL_MIN || parts.length > PARALLEL_MAX) {
        out = { output: `Invalid input for delegate_parallel: expected {"subtasks": [{"title": "...", "task": "..."}]} with ${PARALLEL_MIN}-${PARALLEL_MAX} parts.`, isError: true, durationMs: 0 };
      } else {
        const n = parts.length;
        const limit = Math.max(1, Math.min(config.parallelHelpers ?? 3, n));
        await emit({ type: "message", text: `${n} helpers planned, ${limit} at a time: ${parts.map((p) => p.title).join(" | ").slice(0, 300)}` });
        const results: (RunResult | undefined)[] = new Array(n);
        let next = 0;
        const lane = async () => {
          while (next < n) {
            const k = next++;
            if (stopRequested) {
              results[k] = { status: "CANCELLED", error: "the run was stopped", steps: 0, usage: emptyUsage(), costUsd: 0 };
              continue;
            }
            const p = parts[k]!;
            // Shared sandbox, same time: each helper keeps its scratch files apart.
            const task = `${p.task}\n\n(You are helper ${k + 1} of ${n}, working at the same time as the others in a shared sandbox. Keep your own files under ./helper-${k + 1}/ and don't change files outside it unless the task says so.)`;
            await emit({ type: "message", text: `helper ${k + 1}/${n} started: ${p.title}` });
            const r = await runChild(task, `${idx}.${k + 1}`);
            results[k] = r;
            await emit({ type: "message", text: `helper ${k + 1}/${n} ${r.status.toLowerCase()} in ${r.steps} steps: ${p.title}` });
          }
        };
        await Promise.all(Array.from({ length: limit }, lane));
        const done = results.filter((r) => r?.status === "COMPLETED").length;
        // Rule 6: the merged result stays under 10,000 chars, so each report gets an equal share.
        const share = Math.min(HELPER_REPORT_CHARS, Math.floor(9_000 / n));
        const sections = parts.map((p, k) => {
          const r = results[k]!;
          const report = r.status === "COMPLETED" ? (r.finalText ?? "") : `Helper ${r.status.toLowerCase()}: ${r.error ?? "no result"}`;
          const clipped = report.length > share ? `${report.slice(0, share)}… [report clipped]` : report;
          return `## ${k + 1}. ${p.title} (${r.status.toLowerCase()})\n${wrapUntrusted(`helper-${k + 1}`, clipped)}`;
        });
        out = {
          output: [`${done} of ${n} helpers completed. Merge their reports into one answer; say which parts failed, if any.`, ...sections].join("\n\n"),
          isError: done === 0,
          durationMs: Date.now() - t0,
        };
        await emit({ type: "message", text: `parallel helpers done: ${done}/${n} completed` });
      }
      await db.saveStep({ runId, index: idx, kind: "tool", name: call.name, input: { id: call.id, input: call.input }, output: out, durationMs: out.durationMs });
      return out;
    };

    /** Summarizes older history and continues as a new workflow run with the slim state. */
    const compactAndContinue = async (split: { older: typeof history; kept: typeof history }, estimate: number) => {
      const s = await llm.summarizeHistory({
        runId,
        messages: split.older,
        ...(transcript.summary ? { previousSummary: transcript.summary.text } : {}),
        ...(config.model ? { model: config.model } : {}),
      });
      addUsage(usage, s.usage);
      cost += s.costUsd;
      const count = (transcript.summary?.count ?? 0) + 1;
      await db.saveStep({
        runId,
        index: index++,
        kind: "llm",
        name: `compaction:${s.model}`,
        input: { compaction: count, compactedMessages: split.older.length, promptTokensEstimate: estimate },
        output: { summary: s.summary },
        costUsd: s.costUsd,
        runCostUsd: cost,
      });
      await emit({ type: "message", text: `context compacted (#${count}): ${split.older.length} older messages summarized at ~${estimate} prompt tokens` });
      const next: Carried = {
        runId,
        startedAt,
        usage,
        cost,
        step,
        index,
        waitedMs,
        turnStart,
        sandboxPaused,
        ...(lastMessage !== undefined ? { lastMessage } : {}),
        ...(skippedSinceMessage ? { skippedSinceMessage } : {}),
        ...(routineSent ? { routineSent } : {}),
        ...(checkpoints.count ? { checkpoints } : {}),
        sandboxId: activeSandboxId,
        system,
        config,
        transcript: {
          first: transcript.first,
          summary: {
            text: s.summary,
            userMessages: [...(transcript.summary?.userMessages ?? []), ...userMessages(split.older)],
            atMs: Date.now(),
            count,
          },
          history: split.kept,
        },
        // Signals that arrived during the summary call: carried, not lost.
        inbox: inbox.splice(0),
      };
      if (stopRequested) return await finish("CANCELLED", { error: "stopped by user" });
      return await continueAsNew<typeof agentWorkflow>(input, next, helper);
    };

    while (step - turnStart < limits.maxSteps) {
      await holdForUser();
      if (stopRequested) return await finish("CANCELLED", { error: "stopped by user" });
      if (handBackNote) {
        // Appended, like a user message: history stays append-only (rule 9).
        history.push({ role: "user", content: stamp(handBackNote, Date.now()) });
        handBackNote = undefined;
      }
      if (Date.now() - startedAt - waitedMs > limits.maxWallMs) {
        return await finish("FAILED", { error: `wall time limit (${limits.maxWallMs} ms) exceeded` });
      }
      if (inbox.length > 0) {
        // Appended, never inserted earlier: history stays append-only for the prompt cache (rule 9).
        const text = inbox.splice(0).join("\n\n");
        lastMessage = text;
        // A "Not run ... do not retry" result reads to the model like a standing rule, and in a
        // long-lived thread it then refuses later requests outright. Scope it back to those calls.
        const note = skippedSinceMessage ? `\n\n${SKIPS_ARE_PAST}` : "";
        skippedSinceMessage = false;
        history.push({ role: "user", content: stamp(`Message from the user while you were working:\n${text}${note}`, Date.now()) });
        await emit({ type: "message", text: `user: ${text}` });
      }

      // Compaction check: last call's real prompt size + a rough count of what was appended since.
      if (config.compactAtTokens && lastPrompt > 0) {
        const estimate = lastPrompt + estimateTokens(history.slice(coveredLen));
        // Temporal also suggests continueAsNew when the event history itself gets large.
        if (estimate > config.compactAtTokens || workflowInfo().continueAsNewSuggested) {
          const split = splitForCompaction(history);
          if (split) return await compactAndContinue(split, estimate);
        }
      }
      step++;

      const res = await llm.callLLM({ system, messages: buildContext(transcript), ...llmOpts });
      // The router answered from another provider (e.g. Groq 429 -> local Ollama): make it visible.
      for (const s of res.switches ?? []) {
        log.warn("model switch", { runId, step, ...s });
        await emit({ type: "model_switch", step, ...s });
      }
      addUsage(usage, res.usage);
      cost += res.costUsd;
      lastPrompt = promptTokens(res.usage);
      coveredLen = history.length;
      // The first call of a workflow run may legitimately miss (new run, new summary); later ones
      // share a growing prefix with the previous call and should hit, unless something broke it.
      if (callsThisRun++ > 0 && res.usage.cacheReadTokens === 0) {
        log.warn("prompt cache miss", { runId, step, promptTokens: lastPrompt, model: res.model });
      }
      await db.saveStep({
        runId,
        index: index++,
        kind: "llm",
        name: res.model,
        input: { step },
        output: res.type === "final" ? { text: res.text } : { text: res.text ?? null, calls: res.calls },
        costUsd: res.costUsd,
        // The run's total so far, so the runs list shows a live cost instead of $0 until the end.
        runCostUsd: cost,
      });
      await emit({
        type: "usage",
        tokensIn: tokensIn(usage),
        tokensOut: usage.outputTokens,
        costUsd: cost,
        cacheHitRate: Math.round(cacheHitRate(usage) * 1000) / 1000,
      });

      if (res.type === "final") {
        await emit({ type: "llm", step, text: res.text });
        await rememberTurn(res.text);
        const isThread = req.threadId !== undefined && !helper;
        if (inbox.length === 0 && !isThread) return await finish("COMPLETED", { finalText: res.text });
        // A thread (or a message that arrived while the model answered) continues: keep the answer.
        history.push({ role: "assistant", text: res.text, providerData: res.providerData });
        if (inbox.length === 0) {
          const woke = await idle(res.text);
          if (woke === "stop") return await finish("CANCELLED", { error: "stopped by user" });
          if (woke === "expired") return await finish("COMPLETED", { finalText: res.text }, { thread: true });
        }
        turnStart = step; // a new turn gets the full step budget
        continue;
      }

      await emit({
        type: "llm",
        step,
        ...(res.text ? { text: res.text } : {}),
        toolCalls: res.calls.map((c) => ({ name: c.name, input: c.input })),
      });
      history.push({
        role: "assistant",
        ...(res.text ? { text: res.text } : {}),
        toolCalls: res.calls,
        providerData: res.providerData,
      });

      const overLimit = checkSpend(limits, usage, cost);
      if (overLimit) return await finish("FAILED", { error: overLimit });

      const results: ToolResult[] = [];
      for (const call of res.calls) {
        if (stopRequested) return await finish("CANCELLED", { error: "stopped by user" });
        const idx = index++;
        let out: ToolOutcome;
        const first = authorize(call, config.policy);
        // A routine messages the user at most once, whatever the model tries.
        const onceUsed = routine && routineSent && call.name === SEND_TO_USER;
        const reviewed = !onceUsed && first === "review" ? await reviewCall(call) : null;
        const decision = reviewed?.decision ?? (first as Exclude<Decision, "review">);
        if (onceUsed) {
          out = await skipTool(call, idx, "once_per_routine");
        } else if (decision === "block") {
          out = reviewed ? await skipTool(call, idx, "reviewer", reviewed.reason) : await skipTool(call, idx, "blocked");
        } else if (decision === "ask") {
          const outcome = await askHuman(call, idx, config.approvalTimeoutMs);
          if (outcome === "CANCELLED") return await finish("CANCELLED", { error: "stopped by user while waiting for approval" });
          out = outcome === "APPROVED" ? await execute(call, idx) : await skipTool(call, idx, outcome === "REJECTED" ? "rejected" : "timed_out");
        } else {
          out = await execute(call, idx);
        }
        // Only a send that went through counts (a call with bad arguments sent nothing).
        if (call.name === SEND_TO_USER && !out.isError && !onceUsed) routineSent = true;
        await emit({ type: "tool_result", step, name: call.name, output: out.output, durationMs: out.durationMs });
        results.push({ toolCallId: call.id, output: out.output, isError: out.isError });
      }
      history.push({ role: "tool", results });
    }
    return await finish("FAILED", { error: `step limit (${limits.maxSteps}) reached without a final answer` });
  } catch (err) {
    // continueAsNew works by throwing; it is the hand-off to the next run, not a failure.
    if (err instanceof ContinueAsNew) throw err;
    return await finish("FAILED", { error: failureMessage(err) }, { budget: isBudgetRefusal(err) });
  }
}

/** One-line summary of a call for the approval prompt. */
function describeCall(call: ToolCall): string {
  const input = JSON.stringify(call.input);
  return `${call.name} ${input.length > 500 ? `${input.slice(0, 500)}…` : input}`;
}

/** startRun refused the run: the owner's daily budget is used up (feature 5). */
/** The connector definitions a call needs: its own, or all of them for get_tool_details. Keeps history small. */
function mcpFor(name: string, defs: McpToolDef[] | undefined): McpToolDef[] {
  if (!defs?.length) return [];
  if (name === "get_tool_details") return defs;
  return name.startsWith(MCP_PREFIX) ? defs.filter((d) => d.name === name) : [];
}

function isBudgetRefusal(err: unknown): boolean {
  return err instanceof ActivityFailure && err.cause instanceof ApplicationFailure && err.cause.type === "BudgetExceeded";
}

/** Activity failures wrap the real error as `cause`; surface that, not "Activity task failed". */
function failureMessage(err: unknown): string {
  if (err instanceof ActivityFailure && err.cause) return err.cause.message;
  return err instanceof Error ? err.message : String(err);
}
