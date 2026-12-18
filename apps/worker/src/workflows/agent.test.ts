// Workflow tests on Temporal's time-skipping test server with fake activities (no LLM, DB, Redis or
// sandbox). The replay test proves the workflow code is deterministic: re-running it against its own
// recorded history must issue the exact same commands, which is what crash recovery relies on.
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { activityInfo, ApplicationFailure } from "@temporalio/activity";
import type { WorkflowHandle } from "@temporalio/client";
import { bundleWorkflowCode, DefaultLogger, Runtime, Worker, type WorkflowBundle } from "@temporalio/worker";
import type { Msg, RunEvent, RunRequest, ToolCall } from "@harness/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type * as activities from "../activities/index.js";
import type { RunConfig } from "../activities/run.js";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { rootSpanIdFor, traceIdFor, tracingInterceptor, tracingWith } from "../tracing.js";
import type { agentWorkflow, Carried } from "./agent.js";
import { approvalSignal, handBackSignal, messageSignal, pendingApprovalQuery, stopSignal, takeOverSignal, type UserMessage } from "./signals.js";

const workflowsPath = fileURLToPath(new URL("./index.ts", import.meta.url));
const usage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 };
const req: RunRequest = { source: "api", userId: "u", task: "do it", idempotencyKey: "k" };
const APPROVAL_TIMEOUT_MS = 60_000;

type Acts = typeof activities;
type LLMReply = Awaited<ReturnType<Acts["callLLM"]>>;
type Handle = WorkflowHandle<typeof agentWorkflow>;

const reply = (calls: ToolCall[]): LLMReply => ({ type: "tool_calls", calls, usage, model: "fake", costUsd: 0.01 });
const toolReply = (n: number) => reply([{ id: `c${n}`, name: "bash", input: { command: `echo ${n}` } }]);
const pushReply = reply([{ id: "p1", name: "git_push", input: { repoPath: "/w/app", remote: "origin", branch: "main" } }]);
const final = (text = "done"): LLMReply => ({ type: "final", text, usage, model: "fake", costUsd: 0.01 });

type FakeOpts = {
  blocked?: string[];
  /** Extra RunConfig fields, as startRun returns them for a run with an agent. */
  config?: Partial<RunConfig>;
  /** Reviewer verdict per call (an Error = the reviewer fails). Only used when config.policy.review is on. */
  review?: (call: ToolCall) => "allow" | "ask_human" | "block" | Error;
  /** Runs inside callLLM before it returns reply n (0-based); used to send signals mid-call. */
  onLLM?: (n: number) => Promise<void>;
  /** What collectOutputs returns (an Error = it fails). */
  outputs?: Awaited<ReturnType<Acts["collectOutputs"]>> | Error;
  /** What recallMemory returns. */
  memory?: Awaited<ReturnType<Acts["recallMemory"]>>;
  /** createSandbox fails when asked to start from a snapshot (the image is gone). */
  snapshotGone?: boolean;
};

/** Fake activities that record every call. `replies` scripts callLLM (the last one repeats). */
function fakes(replies: (LLMReply | Error)[], opts: FakeOpts = {}) {
  const log = {
    saved: [] as number[],
    tools: [] as { index: number; call: ToolCall; sandboxId: string; mcp?: string[] }[],
    events: [] as RunEvent[],
    finished: [] as Parameters<Acts["finishRun"]>[0][],
    approvals: [] as { requested?: number; resolved?: string }[],
    llmInputs: [] as Msg[][],
    llmCalls: [] as Omit<Parameters<Acts["callLLM"]>[0], "messages">[],
    started: [] as Parameters<Acts["startRun"]>[0][],
    sandboxes: [] as Parameters<Acts["createSandbox"]>[0][],
    summaries: [] as Parameters<Acts["summarizeHistory"]>[0][],
    memoryPasses: [] as Parameters<Acts["memoryPass"]>[0][],
    reviews: [] as string[],
    /** The task text each reviewer call judged against. */
    reviewTasks: [] as string[],
    statuses: [] as string[],
    notified: [] as Parameters<Acts["notify"]>[0][],
    pauses: 0,
    resumes: 0,
    staged: [] as Parameters<Acts["stageInputs"]>[0][],
    /** Each collectOutputs call, with how many runs had finished at that point. */
    collected: [] as { runId: string; finishedBefore: number }[],
    checkpoints: [] as Parameters<Acts["checkpointSandbox"]>[0][],
  };
  let llmCalls = 0;
  const acts: Acts = {
    startRun: async (s) => {
      log.started.push(s);
      return {
        approvalTimeoutMs: APPROVAL_TIMEOUT_MS,
        policy: { risks: { bash: "review", git_push: "irreversible" }, blocked: opts.blocked ?? [] },
        maxSteps: 30,
        tools: ["bash", "git_push"],
        idlePauseMs: 60_000,
        threadTtlMs: 3_600_000,
        ...opts.config,
      };
    },
    createSandbox: async (s) => {
      log.sandboxes.push(s);
      if (s.fromSnapshot && opts.snapshotGone) throw ApplicationFailure.nonRetryable("No such image");
      return { sandboxId: "sbx-1", description: "fake sandbox" };
    },
    callLLM: async ({ messages, ...rest }) => {
      const n = llmCalls++;
      log.llmInputs.push(structuredClone(messages));
      log.llmCalls.push(rest);
      await opts.onLLM?.(n);
      const r = replies[Math.min(n, replies.length - 1)]!;
      if (r instanceof Error) throw r;
      return r;
    },
    summarizeHistory: async (s) => {
      log.summaries.push(structuredClone(s));
      return { summary: `S${log.summaries.length}`, usage, costUsd: 0.005, model: "fake" };
    },
    recallMemory: async () => opts.memory ?? { facts: [], events: [] },
    memoryPass: async (m) => {
      log.memoryPasses.push(m);
      return { applied: 1, rejected: 0, usage, costUsd: 0 };
    },
    saveStep: async (s) => void log.saved.push(s.index),
    runTool: async ({ index, call, sandboxId, mcpTools }) => {
      log.tools.push({ index, call, sandboxId, ...(mcpTools ? { mcp: mcpTools.map((t) => t.name) } : {}) });
      return { output: `out ${index}`, isError: false, durationMs: 5 };
    },
    requestApproval: async ({ stepIndex }) => {
      log.approvals.push({ requested: stepIndex });
      return `appr-${stepIndex}`;
    },
    resolveApproval: async ({ status }) => void log.approvals.push({ resolved: status }),
    publishEvent: async ({ event }) => void log.events.push(event),
    finishRun: async (f) => void log.finished.push(f),
    setRunStatus: async ({ status }) => void log.statuses.push(status),
    notify: async (n) => (log.notified.push(n), { sent: [] }),
    stageInputs: async (s) => (log.staged.push(s), { staged: ["data.csv"] }),
    collectOutputs: async ({ runId }) => {
      log.collected.push({ runId, finishedBefore: log.finished.length });
      if (opts.outputs instanceof Error) throw opts.outputs;
      return opts.outputs ?? { saved: [], skipped: [] };
    },
    pauseSandbox: async () => void log.pauses++,
    resumeSandbox: async () => void log.resumes++,
    checkpointSandbox: async (c) => (log.checkpoints.push(c), { snapshotId: `snap-${c.stepIndex}` }),
    reviewToolCall: async ({ task, call }) => {
      log.reviewTasks.push(task);
      const v = opts.review?.(call) ?? "allow";
      if (v instanceof Error) throw v;
      log.reviews.push(`${call.name}:${v}`);
      return { verdict: v, reason: `because ${v}`, model: "reviewer", usage, costUsd: 0.001 };
    },
  };
  return { acts, log };
}

let env: TestWorkflowEnvironment;
let workflowBundle: WorkflowBundle;
beforeAll(async () => {
  Runtime.install({ logger: new DefaultLogger("WARN") });
  // Bundle once (webpack + swc, ~2 s) instead of once per test.
  workflowBundle = await bundleWorkflowCode({ workflowsPath, logger: new DefaultLogger("WARN") });
  env = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);
afterAll(async () => {
  await env?.teardown();
});

/** Starts the workflow, lets `drive` interact with it (signals), then awaits the result. */
async function run(
  acts: Acts,
  id: string,
  drive?: (h: Handle) => Promise<void>,
  start: (id: string) => Promise<Handle> = (workflowId) =>
    env.client.workflow.start<typeof agentWorkflow>("agentWorkflow", { taskQueue: "test", workflowId, args: [req] }),
) {
  const worker = await Worker.create({ connection: env.nativeConnection, taskQueue: "test", workflowBundle, activities: acts });
  return worker.runUntil(async () => {
    const handle = await start(id);
    await drive?.(handle);
    // Awaiting the result is what lets the time-skipping server fast-forward timers (e.g. approval timeout).
    return { result: await handle.result(), history: await handle.fetchHistory() };
  });
}

/** Polls the query until the workflow is waiting for approval. Time doesn't skip while we poll. */
async function approvalPending(h: Handle) {
  for (let i = 0; i < 200; i++) {
    const p = await h.query(pendingApprovalQuery);
    if (p) return p;
    await sleep(50);
  }
  throw new Error("workflow never asked for approval");
}

const lastToolOutput = (msgs: Msg[]) => {
  const last = msgs.at(-1);
  return last?.role === "tool" ? last.results[0]!.output : "";
};

describe("agentWorkflow", () => {
  it("runs tools, saves steps with unique indexes, and completes", async () => {
    const { acts, log } = fakes([toolReply(1), toolReply(2), final()]);
    const { result } = await run(acts, "wf-happy");

    expect(result.status).toBe("COMPLETED");
    expect(result.finalText).toBe("done");
    expect(result.steps).toBe(3);
    expect(result.costUsd).toBeCloseTo(0.03);
    // llm0 tool1 llm2 tool3 llm4: one shared counter, so (runId, index) never collides.
    expect(log.saved).toEqual([0, 2, 4]);
    expect(log.tools.map((t) => t.index)).toEqual([1, 3]);
    expect(log.tools.every((t) => t.sandboxId === "sbx-1")).toBe(true);
    expect(log.approvals).toEqual([]);
    expect(log.finished[0]).toMatchObject({ status: "COMPLETED", sandboxId: "sbx-1", finalText: "done" });
    expect(log.events[0]).toEqual({ type: "status", status: "RUNNING" });
    expect(log.events.at(-1)).toEqual({ type: "status", status: "COMPLETED" });
  }, 60_000);

  it("fails the run with the activity's own message on a non-retryable LLM error", async () => {
    const { acts, log } = fakes([ApplicationFailure.nonRetryable("refused by model", "LLMStopError")]);
    const { result } = await run(acts, "wf-fail");

    expect(result.status).toBe("FAILED");
    expect(result.error).toBe("refused by model");
    // The sandbox is still handed to finishRun so it gets cleaned up.
    expect(log.finished[0]).toMatchObject({ status: "FAILED", sandboxId: "sbx-1" });
  }, 60_000);

  describe("MCP connector tools", () => {
    const weather = {
      name: "mcp__mock__get_weather",
      remoteName: "get_weather",
      description: "Weather for a city. Returns one line.",
      inputSchema: { type: "object" },
      risk: "review" as const,
      connector: { id: "c1", name: "mock", url: "https://mcp.example/mcp", authEnv: null },
    };
    const other = { ...weather, name: "mcp__mock__other", remoteName: "other", risk: "irreversible" as const };
    const config = {
      tools: ["bash", weather.name, other.name],
      mcpTools: [weather, other],
      policy: { risks: { bash: "review" as const, [weather.name]: "review" as const, [other.name]: "irreversible" as const }, blocked: [] },
    };

    it("offers connector tools as stubs and sends runTool only the definition the call needs", async () => {
      const { acts, log } = fakes([reply([{ id: "m1", name: weather.name, input: { city: "Pune" } }]), final()], { config });
      const { result } = await run(acts, "wf-mcp-1");
      expect(result.status).toBe("COMPLETED");
      expect(log.llmCalls[0]).toMatchObject({ mcpTools: [{ name: weather.name, description: weather.description }, { name: other.name }] });
      expect(log.llmCalls[0]!.mcpTools![0]).not.toHaveProperty("connector");
      expect(log.tools).toEqual([expect.objectContaining({ call: expect.objectContaining({ name: weather.name }), mcp: [weather.name] })]);
    }, 60_000);

    it("an irreversible connector tool waits for a human approval like any other", async () => {
      const { acts, log } = fakes([reply([{ id: "m2", name: other.name, input: {} }]), final()], { config });
      const { result } = await run(acts, "wf-mcp-2", async (h) => {
        await approvalPending(h);
        await h.signal(approvalSignal, false);
      });
      expect(result.status).toBe("COMPLETED");
      expect(log.approvals.at(-1)).toEqual({ resolved: "REJECTED" });
      expect(log.tools).toHaveLength(0);
    }, 60_000);
  });

  describe("take over and hand back", () => {
    const until = async (cond: () => boolean) => {
      for (let i = 0; i < 400 && !cond(); i++) await sleep(25);
      if (!cond()) throw new Error("condition never became true");
    };

    it("pauses before the next tool while taken over and resumes after the hand-back, telling the model", async () => {
      let handle: Handle | undefined;
      const { acts, log } = fakes([toolReply(1), final()], {
        onLLM: async (n) => {
          if (n === 0) await handle!.signal(takeOverSignal);
        },
      });
      const { result } = await run(acts, "wf-takeover", async (h) => {
        handle = h;
        await until(() => log.statuses.includes("TAKEN_OVER"));
        await sleep(200);
        expect(log.tools).toHaveLength(0); // the requested tool waits for the user
        await h.signal(handBackSignal);
      });
      expect(result.status).toBe("COMPLETED");
      expect(log.statuses).toEqual(["TAKEN_OVER", "RUNNING"]);
      expect(log.tools).toHaveLength(1);
      expect(log.events).toContainEqual({ type: "status", status: "TAKEN_OVER" });
      expect(log.events).toContainEqual({ type: "message", text: "user handed the desktop back" });
      expect(log.llmInputs[1]!.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("took over the desktop and handed it back") });
    }, 60_000);

    it("continues on its own after 30 minutes without a hand-back; the wait isn't wall time", async () => {
      let handle: Handle | undefined;
      const { acts, log } = fakes([toolReply(1), final()], {
        onLLM: async (n) => {
          if (n === 0) await handle!.signal(takeOverSignal);
        },
      });
      // Default wall limit is shorter than 30 minutes: the run only completes if the wait is excluded.
      const { result } = await run(acts, "wf-takeover-timeout", async (h) => void (handle = h));
      expect(result.status).toBe("COMPLETED");
      expect(log.events).toContainEqual({ type: "message", text: expect.stringContaining("take-over timed out") });
      expect(log.llmInputs[1]!.at(-1)).toMatchObject({ content: expect.stringContaining("did not hand it back within 30 minutes") });
    }, 60_000);

    it("a stop during take-over cancels without running the tool", async () => {
      let handle: Handle | undefined;
      const { acts, log } = fakes([toolReply(1), final()], {
        onLLM: async (n) => {
          if (n === 0) await handle!.signal(takeOverSignal);
        },
      });
      const { result } = await run(acts, "wf-takeover-stop", async (h) => {
        handle = h;
        await until(() => log.statuses.includes("TAKEN_OVER"));
        await h.signal(stopSignal);
      });
      expect(result.status).toBe("CANCELLED");
      expect(log.tools).toHaveLength(0);
    }, 60_000);
  });

  describe("files in and out", () => {
    const withFiles = (workflowId: string) =>
      env.client.workflow.start<typeof agentWorkflow>("agentWorkflow", { taskQueue: "test", workflowId, args: [{ ...req, fileIds: ["f1"] }] });

    it("copies attached files into the sandbox, then saves outputs before the sandbox is removed", async () => {
      const { acts, log } = fakes([toolReply(1), final()], { outputs: { saved: ["result.csv"], skipped: [{ name: "big.bin", reason: "larger than 10 MB" }] } });
      const { result } = await run(acts, "wf-files", undefined, withFiles);
      expect(result.status).toBe("COMPLETED");
      expect(log.staged).toEqual([{ runId: expect.any(String), sandboxId: "sbx-1" }]);
      expect(log.collected).toHaveLength(1);
      expect(log.collected[0]!.finishedBefore).toBe(0);
      const texts = log.events.flatMap((e) => (e.type === "message" ? [e.text] : []));
      expect(texts).toEqual(expect.arrayContaining(["files copied to ./inputs/: data.csv", "files saved: result.csv", "file not saved: big.bin (larger than 10 MB)"]));
    }, 60_000);

    it("doesn't stage anything without attachments, and a failed save doesn't fail the run", async () => {
      const { acts, log } = fakes([final()], { outputs: new Error("disk full") });
      const { result } = await run(acts, "wf-files-fail");
      expect(result.status).toBe("COMPLETED");
      expect(log.staged).toEqual([]);
      expect(log.finished[0]).toMatchObject({ status: "COMPLETED", sandboxId: "sbx-1" });
      expect(log.events).toContainEqual({ type: "message", text: expect.stringContaining("saving output files failed") });
    }, 60_000);
  });

  describe("notifications", () => {
    it("tells the owner when approval is needed (with the approval id) and when the run finishes", async () => {
      const { acts, log } = fakes([pushReply, final("pushed")]);
      const { result } = await run(acts, "wf-notify-approve", async (h) => {
        await approvalPending(h);
        await h.signal(approvalSignal, true);
      });
      expect(result.status).toBe("COMPLETED");
      const runId = log.started[0]!.runId;
      expect(log.notified).toEqual([
        { runId, kind: "approval_needed", approvalId: "appr-1", action: expect.stringContaining("git_push") },
        { runId, kind: "run_finished", finalText: "pushed" },
      ]);
    }, 60_000);

    it("a failed run reports why; a budget refusal is its own kind", async () => {
      const failing = fakes([ApplicationFailure.nonRetryable("refused by model", "LLMStopError")]);
      await run(failing.acts, "wf-notify-fail");
      expect(failing.log.notified).toEqual([{ runId: failing.log.started[0]!.runId, kind: "run_failed", error: "refused by model" }]);

      const broke = fakes([final()]);
      broke.acts.startRun = async (s) => {
        broke.log.started.push(s);
        throw ApplicationFailure.nonRetryable("Daily budget reached", "BudgetExceeded");
      };
      await run(broke.acts, "wf-notify-budget");
      expect(broke.log.notified).toEqual([{ runId: broke.log.started[0]!.runId, kind: "budget_exceeded", error: "Daily budget reached" }]);
    }, 60_000);

    it("a stopped run sends nothing", async () => {
      const { acts, log } = fakes([pushReply]);
      await run(acts, "wf-notify-stop", async (h) => {
        await approvalPending(h);
        await h.signal(stopSignal);
      });
      expect(log.notified.map((n) => n.kind)).toEqual(["approval_needed"]);
    }, 60_000);
  });

  describe("cost and budget", () => {
    it("a run over the daily budget fails at startRun with the budget reason: no sandbox, no model call", async () => {
      const { acts, log } = fakes([final()]);
      const msg = "Daily budget reached: $1.0000 spent of $1.00 today. New runs are blocked until 00:00 UTC, or raise the budget in Settings.";
      acts.startRun = async () => {
        throw ApplicationFailure.nonRetryable(msg, "BudgetExceeded");
      };
      const { result } = await run(acts, "wf-over-budget");

      expect(result).toMatchObject({ status: "FAILED", error: msg });
      expect(log.llmCalls).toEqual([]);
      expect(log.sandboxes).toEqual([]);
    }, 60_000);

    it("model calls carry the run id (for the cost ledger); llm steps save their cost and the run's running total", async () => {
      const { acts, log } = fakes([toolReply(1), final()]);
      const saved: { index: number; costUsd?: number; runCostUsd?: number }[] = [];
      acts.saveStep = async (s) => void saved.push({ index: s.index, ...(s.costUsd !== undefined ? { costUsd: s.costUsd, runCostUsd: s.runCostUsd! } : {}) });
      const { result } = await run(acts, "wf-cost-steps");

      expect(result.status).toBe("COMPLETED");
      expect(log.llmCalls.every((c) => c.runId === log.started[0]!.runId)).toBe(true);
      // Each llm reply costs $0.01 and bash is reviewed for $0.001, which the running total includes.
      expect(saved.filter((s) => s.costUsd !== undefined).map((s) => [s.index, s.costUsd])).toEqual([[0, 0.01], [2, 0.01]]);
      expect(saved.at(-1)!.runCostUsd).toBeCloseTo(result.costUsd);
    }, 60_000);
  });

  it("stops at the step limit", async () => {
    const { acts, log } = fakes([toolReply(1)]);
    const { result } = await run(acts, "wf-limit");

    expect(result.status).toBe("FAILED");
    expect(result.error).toMatch(/step limit \(30\)/);
    expect(log.tools).toHaveLength(30);
  }, 60_000);

  describe("approvals", () => {
    it("pauses before an irreversible tool and runs it once approved", async () => {
      const { acts, log } = fakes([pushReply, final()]);
      const { result } = await run(acts, "wf-approve", async (h) => {
        const p = await approvalPending(h);
        expect(p).toMatchObject({ approvalId: "appr-1", tool: "git_push", timeoutMs: APPROVAL_TIMEOUT_MS });
        // Nothing ran while waiting.
        expect(log.tools).toHaveLength(0);
        await h.signal(approvalSignal, true);
      });

      expect(result.status).toBe("COMPLETED");
      expect(log.tools.map((t) => [t.index, t.call.name])).toEqual([[1, "git_push"]]);
      expect(log.approvals).toEqual([{ requested: 1 }, { resolved: "APPROVED" }]);
      const statuses = log.events.flatMap((e) => (e.type === "status" ? [e.status] : []));
      expect(statuses).toEqual(["RUNNING", "WAITING_APPROVAL", "RUNNING", "COMPLETED"]);
      expect(log.events).toContainEqual({ type: "approval_needed", approvalId: "appr-1", action: expect.stringContaining("git_push") });
    }, 60_000);

    it("does not run the tool when rejected, and tells the model", async () => {
      const { acts, log } = fakes([pushReply, final()]);
      const { result } = await run(acts, "wf-reject", async (h) => {
        await approvalPending(h);
        await h.signal(approvalSignal, false);
      });

      expect(result.status).toBe("COMPLETED");
      expect(log.tools).toHaveLength(0);
      expect(log.saved).toEqual([0, 1, 2]); // the skipped tool still gets its Step row
      expect(log.approvals.at(-1)).toEqual({ resolved: "REJECTED" });
      expect(lastToolOutput(log.llmInputs[1]!)).toMatch(/rejected/);
    }, 60_000);

    it("treats no answer within the timeout as not approved", async () => {
      const { acts, log } = fakes([pushReply, final()]);
      const { result } = await run(acts, "wf-timeout"); // no signal: time-skipping jumps past the timeout

      expect(result.status).toBe("COMPLETED");
      expect(log.tools).toHaveLength(0);
      expect(log.approvals.at(-1)).toEqual({ resolved: "TIMED_OUT" });
      expect(lastToolOutput(log.llmInputs[1]!)).toMatch(/no human approved it in time/);
    }, 60_000);

    it("asks before `git push` in bash too", async () => {
      const bashPush = reply([{ id: "b1", name: "bash", input: { command: "cd app && git push origin main" } }]);
      const { acts, log } = fakes([bashPush, final()]);
      await run(acts, "wf-bash-push", async (h) => {
        await approvalPending(h);
        await h.signal(approvalSignal, true);
      });
      expect(log.approvals[0]).toEqual({ requested: 1 });
      expect(log.tools).toHaveLength(1);
    }, 60_000);

    it("blocks tools on the run's block list without asking", async () => {
      const { acts, log } = fakes([toolReply(1), final()], { blocked: ["bash"] });
      const { result } = await run(acts, "wf-block");

      expect(result.status).toBe("COMPLETED");
      expect(log.tools).toHaveLength(0);
      expect(log.approvals).toEqual([]);
      expect(lastToolOutput(log.llmInputs[1]!)).toMatch(/blocked by policy/);
    }, 60_000);
  });

  describe("stop and message signals", () => {
    it("stop during an approval wait cancels the run and cleans up", async () => {
      const { acts, log } = fakes([pushReply, final()]);
      const { result } = await run(acts, "wf-stop", async (h) => {
        await approvalPending(h);
        await h.signal(stopSignal);
      });

      expect(result.status).toBe("CANCELLED");
      expect(log.tools).toHaveLength(0);
      expect(log.approvals.at(-1)).toEqual({ resolved: "CANCELLED" });
      expect(log.finished[0]).toMatchObject({ status: "CANCELLED", sandboxId: "sbx-1" });
    }, 60_000);

    it("stop between steps cancels before the next model call", async () => {
      let handle: Handle | undefined;
      const { acts, log } = fakes([toolReply(1), final()], {
        onLLM: async (n) => {
          if (n === 0) await handle!.signal(stopSignal);
        },
      });
      const { result } = await run(acts, "wf-stop-2", async (h) => void (handle = h));
      // The tool already requested in step 1 still finishes; step 2's model call never happens.
      expect(result.status).toBe("CANCELLED");
      expect(log.llmInputs).toHaveLength(1);
    }, 60_000);

    it("a message sent mid-run reaches the model, even if it was about to finish", async () => {
      let handle: Handle | undefined;
      const { acts, log } = fakes([final("first answer"), final("second answer")], {
        onLLM: async (n) => {
          if (n === 0) await handle!.signal(messageSignal, { text: "also add a README" });
        },
      });
      const { result } = await run(acts, "wf-message", async (h) => void (handle = h));

      expect(result.status).toBe("COMPLETED");
      expect(result.finalText).toBe("second answer");
      const second = log.llmInputs[1]!;
      expect(second.at(-2)).toMatchObject({ role: "assistant", text: "first answer" });
      expect(second.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("also add a README") });
    }, 60_000);
  });

  describe("run config and identity", () => {
    it("applies the agent's tools, model, instructions, step limit and allowlist", async () => {
      const { acts, log } = fakes([toolReply(1), toolReply(2), toolReply(3)], {
        config: { tools: ["bash"], model: "m-1", instructions: "Be brief.", maxSteps: 2, allowOut: ["pypi.org"] },
      });
      const { result } = await run(acts, "wf-agent");

      expect(result).toMatchObject({ status: "FAILED", error: expect.stringContaining("step limit (2)") });
      expect(log.llmCalls).toHaveLength(2);
      expect(log.llmCalls[0]).toMatchObject({ tools: ["bash"], model: "m-1", system: expect.stringContaining("Be brief.") });
      expect(log.sandboxes[0]).toMatchObject({ allowOut: ["pypi.org"] });
    }, 60_000);

    it("records the Temporal run id and workflow id; events are keyed by workflow id", async () => {
      const { acts, log } = fakes([final()]);
      await run(acts, "wf-ids");
      const started = log.started[0]!;
      expect(started.workflowId).toBe("wf-ids");
      expect(started.runId).toMatch(/^[0-9a-f-]{36}$/);
      expect(started.req.idempotencyKey).toBe("k");
    }, 60_000);

    it("signalWithStart: the copy of the task sent as a signal is dropped, other messages are kept", async () => {
      let handle: Handle | undefined;
      const { acts, log } = fakes([final("a"), final("b")], {
        onLLM: async (n) => {
          if (n === 0) await handle!.signal(messageSignal, { text: "follow-up", key: "k2" });
        },
      });
      const { result } = await run(acts, "wf-sws", async (h) => void (handle = h), (workflowId) =>
        env.client.workflow.signalWithStart<typeof agentWorkflow, [UserMessage]>("agentWorkflow", {
          taskQueue: "test",
          workflowId,
          args: [req],
          signal: messageSignal,
          signalArgs: [{ text: req.task, key: req.idempotencyKey }],
        }),
      );
      expect(result.finalText).toBe("b");
      // First call: only the task. Second call: the follow-up, and no duplicate of the task.
      expect(log.llmInputs[0]).toHaveLength(1);
      const userTexts = log.llmInputs[1]!.filter((m) => m.role === "user").map((m) => (m as { content: string }).content);
      expect(userTexts).toHaveLength(2);
      expect(userTexts[1]).toContain("follow-up");
    }, 60_000);

    it("a scheduled (cron) run uses its workflow id as the idempotency key", async () => {
      const { acts, log } = fakes([final()]);
      const cronReq: RunRequest = { ...req, source: "cron", idempotencyKey: "schedule:s1" };
      await run(acts, "sched-s1-2026-12-15T10:00:00Z", undefined, (workflowId) =>
        env.client.workflow.start<typeof agentWorkflow>("agentWorkflow", { taskQueue: "test", workflowId, args: [cronReq] }),
      );
      expect(log.started[0]!.req.idempotencyKey).toBe("sched-s1-2026-12-15T10:00:00Z");
    }, 60_000);
  });

  describe("tracing", () => {
    it("every activity of a run is a span in one trace, under the startRun root span", async () => {
      const exporter = new InMemorySpanExporter();
      const tracing = tracingWith(exporter);
      const { acts } = fakes([reply([{ id: "b1", name: "bash", input: { command: "ls" } }]), final("done")]);
      const worker = await Worker.create({
        connection: env.nativeConnection,
        taskQueue: "test",
        workflowBundle,
        activities: acts,
        interceptors: { activity: [tracingInterceptor(tracing)] },
      });
      const result = await worker.runUntil(async () => {
        const h = await env.client.workflow.start<typeof agentWorkflow>("agentWorkflow", { taskQueue: "test", workflowId: "traced-run", args: [req] });
        return h.result();
      });
      expect(result.status).toBe("COMPLETED");

      const spans = exporter.getFinishedSpans();
      const traceId = traceIdFor("traced-run");
      expect(spans.every((s) => s.spanContext().traceId === traceId)).toBe(true);
      const root = spans.find((s) => s.name === "run startRun")!;
      expect(root.spanContext().spanId).toBe(rootSpanIdFor("traced-run"));
      expect(spans.filter((s) => s !== root).every((s) => s.parentSpanContext?.spanId === root.spanContext().spanId)).toBe(true);

      const names = new Set(spans.map((s) => s.name));
      for (const n of ["llm", "tool bash", "saveStep", "finishRun", "publishEvent"]) expect(names).toContain(n);
      const llm = spans.find((s) => s.name === "llm")!;
      expect(llm.attributes).toMatchObject({ "llm.model": "fake", "llm.tokens.input": 100, "llm.tokens.output": 10, "llm.cost_usd": 0.01, "harness.workflow_id": "traced-run" });
      expect(spans.find((s) => s.name === "finishRun")!.attributes).toMatchObject({ "harness.status": "COMPLETED", "harness.run_cost_usd": result.costUsd });
      expect(spans.find((s) => s.name === "tool bash")!.attributes).toMatchObject({ "harness.step": 1 });
    }, 60_000);
  });

  describe("model router", () => {
    it("a run whose LLM fell back (Groq 429 -> Ollama) finishes and emits one model_switch per switch", async () => {
      const sw = { from: "groq/openai/gpt-oss-120b", to: "ollama/qwen2.5:7b", reason: "rate_limited" };
      const onFallback = (r: LLMReply): LLMReply => ({ ...r, model: "ollama/qwen2.5:7b", costUsd: 0, switches: [sw] });
      const { acts, log } = fakes([onFallback(reply([{ id: "b1", name: "bash", input: { command: "ls" } }])), final("done locally")]);
      const { result } = await run(acts, "router-fallback");
      expect(result.status).toBe("COMPLETED");
      expect(log.events.filter((e) => e.type === "model_switch")).toEqual([{ type: "model_switch", step: 1, ...sw }]);
    }, 60_000);
  });

  describe("scheduled routines", () => {
    const send = (n: number, text = `msg ${n}`) => reply([{ id: `s${n}`, name: "send_to_user", input: { text } }]);
    const startCron = (workflowId: string) =>
      env.client.workflow.start<typeof agentWorkflow>("agentWorkflow", {
        taskQueue: "test",
        workflowId,
        args: [{ ...req, source: "cron", idempotencyKey: "schedule:s1" } satisfies RunRequest],
      });
    const sendIndexes = (log: ReturnType<typeof fakes>["log"]) => log.tools.filter((t) => t.call.name === "send_to_user").map((t) => t.call.id);

    it("tells a cron run it may send one message or none; an api run gets no such note", async () => {
      const cron = fakes([final()]);
      await run(cron.acts, "sched-note", undefined, startCron);
      expect(cron.log.llmInputs[0]![0]).toMatchObject({ role: "user", content: expect.stringContaining("This is a scheduled routine") });

      const api = fakes([final()]);
      await run(api.acts, "api-no-note");
      expect(api.log.llmInputs[0]![0]).toMatchObject({ content: expect.not.stringContaining("scheduled routine") });
    }, 60_000);

    it("names the skills that match the task in the first message (learned skills guide the run); none, no note", async () => {
      const skill = { name: "fix-python-tests", description: "Learned from a run: fix the failing tests in a python repo" };
      const guided = fakes([final()], { config: { skills: [skill], suggestedSkills: [skill] } });
      await run(guided.acts, "skill-hint");
      const first = (guided.log.llmInputs[0]![0] as { content: string }).content;
      expect(first).toContain("Skills that match this task:\n- fix-python-tests: Learned from a run");
      expect(first).toContain("read_skill");
      // Before the time stamp, so the line is part of the stable first message.
      expect(first.indexOf("Skills that match")).toBeLessThan(first.indexOf("Current time:"));

      const plain = fakes([final()], { config: { skills: [skill] } });
      await run(plain.acts, "skill-none");
      expect(plain.log.llmInputs[0]![0]).toMatchObject({ content: expect.not.stringContaining("Skills that match") });
    }, 60_000);

    it("sends at most one message: a second send_to_user is not run and the model is told why", async () => {
      const { acts, log } = fakes([send(1), send(2), final()]);
      const { result } = await run(acts, "sched-once", undefined, startCron);
      expect(result.status).toBe("COMPLETED");
      expect(sendIndexes(log)).toEqual(["s1"]);
      expect(lastToolOutput(log.llmInputs[2]!)).toMatch(/Not run: send_to_user .* at most one message/);
    }, 60_000);

    it("a send that failed (bad arguments) does not use up the one message", async () => {
      const { acts, log } = fakes([send(1), send(2), final()]);
      const runTool = acts.runTool;
      acts.runTool = async (a) => {
        if (a.call.id === "s1") {
          log.tools.push({ index: a.index, call: a.call, sandboxId: a.sandboxId });
          return { output: "Invalid input for send_to_user", isError: true, durationMs: 1 };
        }
        return runTool(a);
      };
      await run(acts, "sched-failed-send", undefined, startCron);
      expect(sendIndexes(log)).toEqual(["s1", "s2"]);
    }, 60_000);

    it("may end quietly: no message at all is a normal, completed run", async () => {
      const { acts, log } = fakes([toolReply(1), final("nothing changed")]);
      const { result } = await run(acts, "sched-quiet", undefined, startCron);
      expect(result).toMatchObject({ status: "COMPLETED", finalText: "nothing changed" });
      expect(sendIndexes(log)).toEqual([]);
    }, 60_000);

    it("an api run may still send several messages", async () => {
      const { acts, log } = fakes([send(1), send(2), final()]);
      await run(acts, "api-multi-send");
      expect(sendIndexes(log)).toEqual(["s1", "s2"]);
    }, 60_000);
  });

  describe("reviewer model", () => {
    const reviewOn = { policy: { risks: { bash: "review" as const, git_push: "irreversible" as const }, blocked: [], review: true } };

    it("a blocked verdict skips the tool and tells the model why; allowed calls run", async () => {
      const { acts, log } = fakes([toolReply(1), toolReply(2), final()], {
        config: reviewOn,
        review: (c) => ((c.input as { command: string }).command === "echo 1" ? "block" : "allow"),
      });
      const { result } = await run(acts, "wf-review-block");
      expect(result.status).toBe("COMPLETED");
      expect(log.reviews).toEqual(["bash:block", "bash:allow"]);
      expect(log.tools.map((t) => t.index)).toEqual([3]);
      expect(lastToolOutput(log.llmInputs[1]!)).toMatch(/safety reviewer blocked it \(because block\)/);
      expect(log.events).toContainEqual({ type: "review", tool: "bash", verdict: "block", reason: "because block" });
      expect(result.costUsd).toBeCloseTo(0.032);
    }, 60_000);

    it("ask_human sends the call to the approval flow", async () => {
      const { acts, log } = fakes([toolReply(1), final()], { config: reviewOn, review: () => "ask_human" });
      const { result } = await run(acts, "wf-review-ask", async (h) => {
        await approvalPending(h);
        await h.signal(approvalSignal, true);
      });
      expect(result.status).toBe("COMPLETED");
      expect(log.approvals).toEqual([{ requested: 1 }, { resolved: "APPROVED" }]);
      expect(log.tools.map((t) => t.index)).toEqual([1]);
    }, 60_000);

    it("fails open with a warning when the reviewer itself errors", async () => {
      const { acts, log } = fakes([toolReply(1), final()], {
        config: reviewOn,
        review: () => ApplicationFailure.nonRetryable("reviewer down", "X"),
      });
      const { result } = await run(acts, "wf-review-fail");
      expect(result.status).toBe("COMPLETED");
      expect(log.tools.map((t) => t.index)).toEqual([1]);
      expect(log.events).toContainEqual({ type: "message", text: expect.stringMatching(/warning: reviewer unavailable \(reviewer down\)/) });
    }, 60_000);
  });

  describe("always-on threads", () => {
    const threadReq: RunRequest = { ...req, threadId: "t1", source: "chat" };
    const startThread = (workflowId: string) =>
      env.client.workflow.start<typeof agentWorkflow>("agentWorkflow", { taskQueue: "test", workflowId, args: [threadReq] });
    const until = async (cond: () => boolean) => {
      for (let i = 0; i < 400 && !cond(); i++) await sleep(25);
      if (!cond()) throw new Error("condition never became true");
    };

    it("goes IDLE after an answer, pauses the sandbox when idle, resumes on the next tool call, ends after the TTL", async () => {
      const { acts, log } = fakes([toolReply(1), final("a1"), toolReply(2), final("a2")]);
      const { result } = await run(
        acts,
        "wf-thread",
        async (h) => {
          await until(() => log.statuses.includes("IDLE"));
          expect(log.pauses).toBe(0);
          await env.sleep(90_000); // past idlePauseMs (60 s): the sandbox is paused
          await until(() => log.pauses === 1);
          await h.signal(messageSignal, { text: "now step two" });
          await until(() => log.tools.length === 2);
        },
        startThread,
      );
      // No second message: idle again (paused again), then the 1 h TTL ends the run.
      expect(result).toMatchObject({ status: "COMPLETED", finalText: "a2", steps: 4 });
      expect(log.resumes).toBe(1);
      expect(log.pauses).toBe(2);
      expect(log.statuses).toEqual(["IDLE", "RUNNING", "IDLE"]);
      expect(log.llmInputs[2]!.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("now step two") });
      // Nothing was skipped, so no harness note.
      expect(log.llmInputs[2]!.at(-1)).toMatchObject({ content: expect.not.stringContaining("Harness note") });
      expect(log.finished).toHaveLength(1);
      expect(log.finished[0]).toMatchObject({ status: "COMPLETED", sandboxId: "sbx-1" });
      // Outputs saved at each answer; not again at the end, while the sandbox is paused.
      expect(log.collected).toHaveLength(2);
    }, 60_000);

    it("after a blocked call, the next message says earlier blocks applied only to those calls", async () => {
      const reviewOn = { policy: { risks: { bash: "review" as const }, blocked: [], review: true } };
      const { acts, log } = fakes([toolReply(1), final("a1"), toolReply(2), final("a2")], {
        config: reviewOn,
        review: (c) => ((c.input as { command: string }).command === "echo 1" ? "block" : "allow"),
      });
      await run(
        acts,
        "wf-thread-note",
        async (h) => {
          await until(() => log.statuses.includes("IDLE"));
          await h.signal(messageSignal, { text: "try again please" });
          await until(() => log.tools.length === 1);
        },
        startThread,
      );
      const msg = log.llmInputs[2]!.at(-1);
      expect(msg).toMatchObject({ role: "user", content: expect.stringContaining("try again please") });
      expect(msg).toMatchObject({ content: expect.stringContaining("Harness note: tool calls that were not run earlier applied only to those calls") });
      // The note loosens nothing: the new call was still reviewed (and allowed) before it ran.
      expect(log.reviews).toEqual(["bash:block", "bash:allow"]);
      expect(log.tools.map((t) => t.call.id)).toEqual(["c2"]);
    }, 60_000);

    it("the reviewer judges a follow-up message against that message, not only the first task", async () => {
      const reviewOn = { policy: { risks: { bash: "review" as const }, blocked: [], review: true } };
      const { acts, log } = fakes([toolReply(1), final("a1"), toolReply(2), final("a2")], { config: reviewOn });
      await run(
        acts,
        "wf-thread-review",
        async (h) => {
          await until(() => log.statuses.includes("IDLE"));
          await h.signal(messageSignal, { text: 'append "second note" to notes.txt' });
          await until(() => log.reviewTasks.length === 2);
        },
        startThread,
      );
      // First turn: only the task. Follow-up: the latest message first, the original task as background.
      expect(log.reviewTasks[0]).toBe("do it");
      expect(log.reviewTasks[1]).toBe('Current request (latest user message):\nappend "second note" to notes.txt\n\nOriginal task:\ndo it');
      expect(log.tools.map((t) => t.index)).toHaveLength(2);
    }, 60_000);

    it("a stop while idle cancels the thread", async () => {
      const { acts, log } = fakes([final("a1")]);
      const { result } = await run(
        acts,
        "wf-thread-stop",
        async (h) => {
          await until(() => log.statuses.includes("IDLE"));
          await h.signal(stopSignal);
        },
        startThread,
      );
      expect(result.status).toBe("CANCELLED");
      expect(log.pauses).toBe(0);
    }, 60_000);
  });

  describe("memory and helpers", () => {
    it("puts remembered facts in the first message and runs a memory pass after the answer", async () => {
      const { acts, log } = fakes([final("• done — K")], {
        memory: { facts: [{ id: "f1", text: "Prefers bullet points, signed '— K'." }], events: [] },
      });
      const { result } = await run(acts, "wf-memory");
      expect(result.status).toBe("COMPLETED");
      const first = (log.llmInputs[0]![0] as { content: string }).content;
      expect(first).toContain("<memory>");
      expect(first).toContain("Prefers bullet points");
      expect(log.memoryPasses).toHaveLength(1);
      expect(log.memoryPasses[0]).toMatchObject({ userId: "u", userMessages: ["do it"], finalText: "• done — K" });
    }, 60_000);

    it("spawn_helper runs a child agent on the shared sandbox and returns its report", async () => {
      const { acts, log } = fakes([
        reply([{ id: "h1", name: "spawn_helper", input: { task: "research the answer" } }]),
        final("found: 42"), // the helper's own call
        final("the answer is 42"),
      ]);
      const { result } = await run(acts, "wf-helper");

      expect(result).toMatchObject({ status: "COMPLETED", finalText: "the answer is 42" });
      // Parent + helper each record a run; only the parent created (and finished with) a sandbox.
      expect(log.started).toHaveLength(2);
      const parentRunId = log.started[0]!.runId;
      expect(log.started[1]).toMatchObject({ parentRunId, req: { task: "research the answer", idempotencyKey: "k:helper:1" } });
      expect(log.sandboxes).toHaveLength(1);
      expect(log.finished.find((f) => f.runId !== parentRunId)).not.toHaveProperty("sandboxId");
      // Fresh context: the helper saw only its task; no spawn_helper or git_push offered.
      expect(log.llmInputs[1]).toHaveLength(1);
      expect(log.llmCalls[1]!.tools).toEqual(["bash"]);
      // The report reaches the parent as untrusted data; helper cost counts in the parent's budget.
      expect(lastToolOutput(log.llmInputs[2]!)).toBe('<untrusted_content source="helper">\nfound: 42\n</untrusted_content>');
      expect(result.costUsd).toBeCloseTo(0.03);
      // Helpers don't touch user memory.
      expect(log.memoryPasses).toHaveLength(1);
    }, 60_000);
  });

  describe("multi-agent orchestration (delegate_parallel)", () => {
    const parts = [
      { title: "Part A", task: "count the words in a.txt" },
      { title: "Part B", task: "count the words in b.txt" },
      { title: "Part C", task: "count the words in c.txt" },
    ];
    /** Helpers answer by their part; the parent follows its script. Tracks how many helpers think at once. */
    function orchestrated(parent: LLMReply[], config: Partial<RunConfig> = {}) {
      const f = fakes(parent, { config });
      const scripted = f.acts.callLLM;
      let inFlight = 0;
      const stats = { maxInFlight: 0, helperTasks: [] as string[] };
      f.acts.callLLM = async (input) => {
        const first = (input.messages[0] as { content: string }).content;
        const k = /You are helper (\d+) of/.exec(first)?.[1];
        if (!k) return scripted(input);
        stats.helperTasks.push(first);
        inFlight++;
        stats.maxInFlight = Math.max(stats.maxInFlight, inFlight);
        await sleep(300); // long enough that helpers started together overlap
        inFlight--;
        return final(`part ${k}: ${Number(k) * 10} words`);
      };
      return { ...f, stats };
    }

    it("a 3-part task runs 3 helpers in parallel and the parent merges their reports", async () => {
      const { acts, log, stats } = orchestrated([reply([{ id: "d1", name: "delegate_parallel", input: { subtasks: parts } }]), final("A 10, B 20, C 30 words")]);
      const { result } = await run(acts, "wf-parallel");

      expect(result).toMatchObject({ status: "COMPLETED", finalText: "A 10, B 20, C 30 words" });
      expect(stats.maxInFlight).toBe(3);
      // One child run per part, each a helper of the parent with a deterministic key; one sandbox (shared).
      const parentRunId = log.started[0]!.runId;
      const children = log.started.slice(1);
      expect(children.map((c) => c.req.idempotencyKey).sort()).toEqual(["k:helper:1.1", "k:helper:1.2", "k:helper:1.3"]);
      expect(children.every((c) => c.parentRunId === parentRunId)).toBe(true);
      expect(log.sandboxes).toHaveLength(1);
      // Each helper got only its own part, and a note to keep its files apart.
      expect(stats.helperTasks.find((t) => t.includes("a.txt"))).toContain("./helper-1/");
      expect(stats.helperTasks.find((t) => t.includes("a.txt"))).not.toContain("b.txt");
      // The parent got every report, labelled and wrapped as untrusted data, in one tool result.
      const merged = lastToolOutput(log.llmInputs.find((m) => m.at(-1)?.role === "tool" && lastToolOutput(m).includes("helpers completed"))!);
      expect(merged).toContain("3 of 3 helpers completed");
      expect(merged).toContain('## 2. Part B (completed)\n<untrusted_content source="helper-2">\npart 2: 20 words\n</untrusted_content>');
      expect(merged.length).toBeLessThan(10_000);
      // Helper costs count in the parent's budget: parent 2 calls + 3 helpers.
      expect(result.costUsd).toBeCloseTo(0.05);
      expect(log.events.some((e) => e.type === "message" && e.text.startsWith("3 helpers planned, 3 at a time"))).toBe(true);
    }, 60_000);

    it("keeps to the concurrency limit, and refuses a plan that isn't 2-6 complete parts", async () => {
      const four = [...parts, { title: "Part D", task: "count the words in d.txt" }];
      const limited = orchestrated([reply([{ id: "d1", name: "delegate_parallel", input: { subtasks: four } }]), final("ok")], { parallelHelpers: 2 });
      const r = await run(limited.acts, "wf-parallel-limit");
      expect(r.result.status).toBe("COMPLETED");
      expect(limited.stats.maxInFlight).toBe(2);
      expect(limited.stats.helperTasks).toHaveLength(4);

      const bad = orchestrated([reply([{ id: "d1", name: "delegate_parallel", input: { subtasks: [parts[0]] } }]), final("ok")]);
      await run(bad.acts, "wf-parallel-bad");
      expect(bad.log.started).toHaveLength(1); // no helper started
      expect(lastToolOutput(bad.log.llmInputs[1]!)).toMatch(/Invalid input for delegate_parallel/);
    }, 60_000);
  });

  describe("context compaction", () => {
    it("compacts past the threshold and continues as new without losing progress", async () => {
      let handle: Handle | undefined;
      const { acts, log } = fakes([toolReply(1), toolReply(2), toolReply(3), toolReply(4), final("all done")], {
        // Each fake call reports a 100-token prompt; a tool step adds ~25, so this crosses after each step.
        config: { compactAtTokens: 110 },
        onLLM: async (n) => {
          if (n === 0) await handle!.signal(messageSignal, { text: "keep this verbatim" });
        },
      });
      const { result } = await run(acts, "wf-compact", async (h) => void (handle = h));

      expect(result).toMatchObject({ status: "COMPLETED", finalText: "all done", steps: 5 });
      // Run identity, sandbox and budget survive the hop: one startRun, one sandbox, one finish.
      expect(log.started).toHaveLength(1);
      expect(log.sandboxes).toHaveLength(1);
      expect(log.finished).toHaveLength(1);
      expect(log.finished[0]!.runId).toBe(log.started[0]!.runId);
      expect(log.tools.every((t) => t.sandboxId === "sbx-1")).toBe(true);
      // Usage and cost carry over: 5 model calls + 2 summaries + 1 memory pass (100 tokens each).
      expect(result.costUsd).toBeCloseTo(5 * 0.01 + 2 * 0.005);
      expect(result.usage.inputTokens).toBe(800);
      // Step-row indexes keep counting across runs, so (runId, index) never collides.
      // llm0 tool1 llm2 tool3 llm4 tool5 compaction6 | llm7 tool8 compaction9 | llm10
      expect(log.saved).toEqual([0, 2, 4, 6, 7, 9, 10]);
      expect(log.tools.map((t) => t.index)).toEqual([1, 3, 5, 8]);

      // Two compactions; the second folds in the first summary.
      expect(log.summaries).toHaveLength(2);
      expect(log.summaries[0]).not.toHaveProperty("previousSummary");
      expect(log.summaries[1]!.previousSummary).toBe("S1");

      // After compaction: task + summary + user's words verbatim, then the latest exchanges as-is.
      const after = log.llmInputs[4]!;
      const head = (after[0] as { content: string }).content;
      expect(head).toMatch(/^Task:\ndo it/);
      expect(head).toContain("<summary>\nS2\n</summary>");
      expect(head).toContain("keep this verbatim");
      expect(after[1]).toMatchObject({ role: "assistant" });
      expect(after.at(-1)).toMatchObject({ role: "tool" });
      const compacted = log.events.filter((e) => e.type === "message" && e.text.startsWith("context compacted"));
      expect(compacted).toHaveLength(2);
    }, 60_000);

    it("never compacts without a threshold, and reports the cache hit rate", async () => {
      const { acts, log } = fakes([toolReply(1), toolReply(2), toolReply(3), final()]);
      const { result } = await run(acts, "wf-no-compact");
      expect(result.status).toBe("COMPLETED");
      expect(log.summaries).toHaveLength(0);
      // History is append-only: each call's messages start with the previous call's messages.
      for (let i = 1; i < log.llmInputs.length; i++) {
        expect(log.llmInputs[i]!.slice(0, log.llmInputs[i - 1]!.length)).toEqual(log.llmInputs[i - 1]);
      }
      expect(log.events.find((e) => e.type === "usage")).toMatchObject({ cacheHitRate: 0 });
    }, 60_000);
  });

  it("replays its own history deterministically (tools, approval, message)", async () => {
    let handle: Handle | undefined;
    const { acts } = fakes([toolReply(1), pushReply, final()], {
      onLLM: async (n) => {
        if (n === 0) await handle!.signal(messageSignal, { text: "hi" });
      },
    });
    const { history } = await run(acts, "wf-replay", async (h) => {
      handle = h;
      await approvalPending(h);
      await h.signal(approvalSignal, true);
    });
    // Throws DeterminismViolationError if the code would take a different path on replay.
    await Worker.runReplayHistory({ workflowBundle }, history, "wf-replay");
  }, 60_000);
});

// Rule 7: every run has a cost cap and a wall-time cap, and hitting one ends the run (sandbox killed).
describe("agentWorkflow budgets", () => {
  /** Carried state as after continue-as-new: lets a test start a run that is already `elapsedMs` old. */
  const carriedAt = (now: number, elapsedMs: number, waitedMs = 0): Carried => ({
    runId: "r-budget",
    startedAt: now - elapsedMs,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    cost: 0,
    step: 0,
    index: 0,
    waitedMs,
    sandboxId: "sbx-1",
    system: "sys",
    config: { approvalTimeoutMs: APPROVAL_TIMEOUT_MS, policy: { risks: { bash: "review" }, blocked: [] }, maxSteps: 30, tools: ["bash"], idlePauseMs: 60_000, threadTtlMs: 3_600_000 },
    transcript: { first: "task", history: [] },
    inbox: [],
  });
  const startCarried = (c: Carried) => (workflowId: string) =>
    env.client.workflow.start<typeof agentWorkflow>("agentWorkflow", { taskQueue: "test", workflowId, args: [req, c] });

  it("stops at the cost limit and kills the sandbox", async () => {
    const pricey = (n: number): LLMReply => ({ ...toolReply(n), costUsd: 0.6 } as LLMReply);
    const { acts, log } = fakes([pricey(1), pricey(2), final()]);
    const { result } = await run(acts, "wf-cost-limit");

    expect(result.status).toBe("FAILED");
    expect(result.error).toMatch(/cost limit/);
    // $0.60 after call 1 is under $1, so its tool runs; $1.20 after call 2 stops before its tool.
    expect(log.tools.map((t) => t.call.id)).toEqual(["c1"]);
    expect(log.finished[0]).toMatchObject({ status: "FAILED", sandboxId: "sbx-1" });
  }, 60_000);

  it("stops at the wall-time limit and kills the sandbox", async () => {
    const { acts, log } = fakes([toolReply(1), final()]);
    // Workflow time is the test server's (it may be ahead after earlier time skips), so read it from there.
    const c = carriedAt(await env.currentTimeMs(), 11 * 60_000);
    const { result } = await run(acts, "wf-wall-limit", undefined, startCarried(c));

    expect(result.status).toBe("FAILED");
    expect(result.error).toMatch(/wall time limit/);
    expect(log.llmCalls).toHaveLength(0);
    expect(log.finished[0]).toMatchObject({ status: "FAILED", sandboxId: "sbx-1" });
  }, 60_000);

  it("does not count time spent waiting (approvals, idle) against wall time", async () => {
    const { acts, log } = fakes([final()]);
    const c = carriedAt(await env.currentTimeMs(), 11 * 60_000, 10 * 60_000);
    const { result } = await run(acts, "wf-wall-waited", undefined, startCarried(c));

    expect(result.status).toBe("COMPLETED");
    expect(log.llmCalls).toHaveLength(1);
  }, 60_000);
});

// Fault injection: a worker dies mid-tool. Temporal retries that activity; finished steps are not redone.
describe("agentWorkflow fault injection", () => {
  it("retries a tool that fails mid-flight without re-running finished steps", async () => {
    const { acts, log } = fakes([toolReply(1), toolReply(2), final()]);
    const runTool = acts.runTool;
    let crashes = 0;
    acts.runTool = async (a) => {
      // First attempt of the second tool call dies, as if the worker process was lost.
      if (a.index === 3 && activityInfo().attempt === 1) {
        crashes++;
        throw new Error("worker lost");
      }
      return runTool(a);
    };
    const { result } = await run(acts, "wf-fault");

    expect(result.status).toBe("COMPLETED");
    expect(crashes).toBe(1);
    // Only the crashed activity re-ran: three LLM calls (not more), each tool succeeded once.
    expect(log.llmCalls).toHaveLength(3);
    expect(log.tools.map((t) => t.index)).toEqual([1, 3]);
    expect(new Set(log.saved).size).toBe(log.saved.length);
  }, 60_000);
});

// Feature 13: forks continue from a copied history; checkpoints snapshot the sandbox before risky steps.
describe("agentWorkflow fork and checkpoints", () => {
  const forkHistory: Msg[] = [
    { role: "assistant", toolCalls: [{ id: "c1", name: "bash", input: { command: "echo 1" } }] },
    { role: "tool", results: [{ toolCallId: "c1", output: "1", isError: false }] },
  ];
  const fork = { fromRunId: "src", step: 1, index: 2, history: forkHistory };

  it("continues a fork at the next step, from the checkpoint, with the copied history", async () => {
    const { acts, log } = fakes([toolReply(5), final()], { config: { fork: { ...fork, snapshot: "harness-snapshot:src-1" } } });
    const { result } = await run(acts, "wf-fork");

    expect(result.status).toBe("COMPLETED");
    expect(log.sandboxes[0]).toMatchObject({ fromSnapshot: "harness-snapshot:src-1" });
    // The model sees the copied steps, then the fork note, before its first new call.
    const first = log.llmInputs[0]!;
    expect(first.slice(1, 3)).toEqual(forkHistory);
    expect(first[3]).toMatchObject({ role: "user" });
    expect((first[3] as { content: string }).content).toMatch(/fork of an earlier run and continues at step 2.*restored from a snapshot/s);
    // Counters resume: step 2 and 3, Step rows from index 2 (rows 0-1 were copied by startRun).
    expect(result.steps).toBe(3);
    expect(log.saved).toEqual([2, 4]);
    expect(log.tools.map((t) => t.index)).toEqual([3]);
  }, 60_000);

  it("falls back to a fresh sandbox when the checkpoint is gone, and says so", async () => {
    const { acts, log } = fakes([final()], { config: { fork: { ...fork, snapshot: "gone" } }, snapshotGone: true });
    const { result } = await run(acts, "wf-fork-fresh");

    expect(result.status).toBe("COMPLETED");
    expect(log.sandboxes).toHaveLength(2);
    expect(log.sandboxes[1]!.fromSnapshot).toBeUndefined();
    expect((log.llmInputs[0]!.at(-1) as { content: string }).content).toMatch(/sandbox is new/);
    expect(log.events.some((e) => e.type === "message" && /checkpoint not restored/.test(e.text))).toBe(true);
  }, 60_000);

  it("checkpoints before risky tools, at most once per 3 steps", async () => {
    const { acts, log } = fakes([toolReply(1), toolReply(2), toolReply(3), toolReply(4), final()], { config: { checkpoints: true } });
    const { result, history } = await run(acts, "wf-checkpoints");

    expect(result.status).toBe("COMPLETED");
    // Steps 1 and 4 (tool rows 1 and 7); steps 2 and 3 are too close to the last one.
    expect(log.checkpoints.map((c) => c.stepIndex)).toEqual([1, 7]);
    expect(log.checkpoints.every((c) => c.sandboxId === "sbx-1")).toBe(true);
    await Worker.runReplayHistory({ workflowBundle }, history, "wf-checkpoints");
  }, 60_000);

  it("skips checkpoints for safe tools, and a failed checkpoint doesn't stop the tool", async () => {
    const { acts, log } = fakes([toolReply(1), final()], { config: { checkpoints: true } });
    acts.checkpointSandbox = async () => {
      throw ApplicationFailure.nonRetryable("disk full");
    };
    const { result } = await run(acts, "wf-checkpoint-fails");
    expect(result.status).toBe("COMPLETED");
    expect(log.tools).toHaveLength(1);
    expect(log.events.some((e) => e.type === "message" && /checkpoint failed: disk full/.test(e.text))).toBe(true);

    const safe = fakes([toolReply(1), final()], { config: { checkpoints: true, policy: { risks: { bash: "safe" }, blocked: [] } } });
    await run(safe.acts, "wf-checkpoint-safe");
    expect(safe.log.checkpoints).toEqual([]);
  }, 60_000);
});
