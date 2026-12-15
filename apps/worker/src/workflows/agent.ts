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
import {
  ActivityFailure,
  condition,
  ContinueAsNew,
  continueAsNew,
  log,
  proxyActivities,
  setHandler,
  workflowInfo,
} from "@temporalio/workflow";
import type { Usage } from "@harness/llm";
import type { RunEvent, RunRequest, ToolCall, ToolResult } from "@harness/shared";
import type * as activities from "../activities/index.js";
import type { RunConfig } from "../activities/run.js";
import type { ToolOutcome } from "../tools/execute.js";
import { authorize, notRunResult } from "../core/authorize.js";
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
import { approvalSignal, messageSignal, pendingApprovalQuery, stopSignal, type PendingApproval } from "./signals.js";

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
};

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
const tools = proxyActivities<typeof activities>({
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "30 seconds",
  retry: { maximumAttempts: 3, initialInterval: "2 seconds" },
});

export async function agentWorkflow(input: RunRequest, carried?: Carried): Promise<RunResult> {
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
  let sandboxId: string | undefined = carried?.sandboxId;
  /** Time spent waiting for humans; excluded from the wall-time limit, which guards runaway work. */
  let waitedMs = carried?.waitedMs ?? 0;

  // --- Signals: handlers only record intent; the loop acts on it at safe points. ---
  const inbox: string[] = [...(carried?.inbox ?? [])];
  let stopRequested = false;
  let waiting: { info: PendingApproval; decision?: boolean } | null = null;
  setHandler(messageSignal, (msg) => {
    // signalWithStart's copy of the task we were started with: already in the first message.
    if (msg.key !== undefined && msg.key === input.idempotencyKey) return;
    inbox.push(msg.text);
  });
  setHandler(stopSignal, () => void (stopRequested = true));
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

  const finish = async (status: RunResult["status"], extra: { finalText?: string; error?: string }): Promise<RunResult> => {
    if (extra.error !== undefined) {
      await emit({ type: "message", text: status === "CANCELLED" ? `Run stopped: ${extra.error}` : `Run failed: ${extra.error}` });
    }
    await db.finishRun({ runId, status, usage, costUsd: cost, ...extra, ...(sandboxId ? { sandboxId } : {}) });
    await emit({ type: "status", status });
    return { status, ...extra, steps: step, usage, costUsd: cost };
  };

  /** Records a tool call that did not run, so the Step log and the model both see why. */
  const skipTool = async (call: ToolCall, idx: number, reason: "blocked" | "rejected" | "timed_out"): Promise<ToolOutcome> => {
    const out: ToolOutcome = { output: notRunResult(call.name, reason), isError: true, durationMs: 0 };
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
      config = await db.startRun({ runId, workflowId, req });
      await emit({ type: "status", status: "RUNNING" });
      const sbx = await sandboxes.createSandbox({ runId, ...(config.allowOut ? { allowOut: config.allowOut } : {}) });
      sandboxId = sbx.sandboxId; // workflow state: replay restores it; activities reconnect with it
      system = systemPrompt(sbx.description, config.instructions);
      transcript = { first: firstMessage(req.task, req.context, startedAt), history: [] };
    }
    const limits = { ...DEFAULT_LIMITS, maxSteps: config.maxSteps };
    const llmOpts = { tools: config.tools, ...(config.model ? { model: config.model } : {}) };
    const history = transcript.history; // appended to in place; buildContext reads it each step
    // Set by createSandbox above, or carried from the previous run.
    const activeSandboxId = sandboxId!;

    /** Prompt size of the last call, and how much history it covered: the base for the next estimate. */
    let lastPrompt = 0;
    let coveredLen = 0;
    let callsThisRun = 0;

    /** Summarizes older history and continues as a new workflow run with the slim state. */
    const compactAndContinue = async (split: { older: typeof history; kept: typeof history }, estimate: number) => {
      const s = await llm.summarizeHistory({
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
      return await continueAsNew<typeof agentWorkflow>(input, next);
    };

    while (step < limits.maxSteps) {
      if (stopRequested) return await finish("CANCELLED", { error: "stopped by user" });
      if (Date.now() - startedAt - waitedMs > limits.maxWallMs) {
        return await finish("FAILED", { error: `wall time limit (${limits.maxWallMs} ms) exceeded` });
      }
      if (inbox.length > 0) {
        // Appended, never inserted earlier: history stays append-only for the prompt cache (rule 9).
        const text = inbox.splice(0).join("\n\n");
        history.push({ role: "user", content: stamp(`Message from the user while you were working:\n${text}`, Date.now()) });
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
        if (inbox.length === 0) return await finish("COMPLETED", { finalText: res.text });
        // A message arrived while the model was answering: let it respond to that instead of ending.
        history.push({ role: "assistant", text: res.text, providerData: res.providerData });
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
        const decision = authorize(call, config.policy);
        if (decision === "block") {
          out = await skipTool(call, idx, "blocked");
        } else if (decision === "ask") {
          const outcome = await askHuman(call, idx, config.approvalTimeoutMs);
          if (outcome === "CANCELLED") return await finish("CANCELLED", { error: "stopped by user while waiting for approval" });
          out =
            outcome === "APPROVED"
              ? await tools.runTool({ runId, workflowId, sandboxId: activeSandboxId, step, index: idx, call })
              : await skipTool(call, idx, outcome === "REJECTED" ? "rejected" : "timed_out");
        } else {
          out = await tools.runTool({ runId, workflowId, sandboxId: activeSandboxId, step, index: idx, call });
        }
        await emit({ type: "tool_result", step, name: call.name, output: out.output, durationMs: out.durationMs });
        results.push({ toolCallId: call.id, output: out.output, isError: out.isError });
      }
      history.push({ role: "tool", results });
    }
    return await finish("FAILED", { error: `step limit (${limits.maxSteps}) reached without a final answer` });
  } catch (err) {
    // continueAsNew works by throwing; it is the hand-off to the next run, not a failure.
    if (err instanceof ContinueAsNew) throw err;
    return await finish("FAILED", { error: failureMessage(err) });
  }
}

/** One-line summary of a call for the approval prompt. */
function describeCall(call: ToolCall): string {
  const input = JSON.stringify(call.input);
  return `${call.name} ${input.length > 500 ? `${input.slice(0, 500)}…` : input}`;
}

/** Activity failures wrap the real error as `cause`; surface that, not "Activity task failed". */
function failureMessage(err: unknown): string {
  if (err instanceof ActivityFailure && err.cause) return err.cause.message;
  return err instanceof Error ? err.message : String(err);
}
