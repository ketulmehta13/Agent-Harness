// Workflow tests on Temporal's time-skipping test server with fake activities (no LLM, DB, Redis or
// sandbox). The replay test proves the workflow code is deterministic: re-running it against its own
// recorded history must issue the exact same commands, which is what crash recovery relies on.
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { ApplicationFailure } from "@temporalio/activity";
import type { WorkflowHandle } from "@temporalio/client";
import { bundleWorkflowCode, DefaultLogger, Runtime, Worker, type WorkflowBundle } from "@temporalio/worker";
import type { Msg, RunEvent, RunRequest, ToolCall } from "@harness/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type * as activities from "../activities/index.js";
import type { agentWorkflow } from "./agent.js";
import { approvalSignal, messageSignal, pendingApprovalQuery, stopSignal } from "./signals.js";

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
  /** Runs inside callLLM before it returns reply n (0-based); used to send signals mid-call. */
  onLLM?: (n: number) => Promise<void>;
};

/** Fake activities that record every call. `replies` scripts callLLM (the last one repeats). */
function fakes(replies: (LLMReply | Error)[], opts: FakeOpts = {}) {
  const log = {
    saved: [] as number[],
    tools: [] as { index: number; call: ToolCall; sandboxId: string }[],
    events: [] as RunEvent[],
    finished: [] as Parameters<Acts["finishRun"]>[0][],
    approvals: [] as { requested?: number; resolved?: string }[],
    llmInputs: [] as Msg[][],
  };
  let llmCalls = 0;
  const acts: Acts = {
    startRun: async () => ({
      approvalTimeoutMs: APPROVAL_TIMEOUT_MS,
      policy: { risks: { bash: "review", git_push: "irreversible" }, blocked: opts.blocked ?? [] },
    }),
    createSandbox: async () => ({ sandboxId: "sbx-1", description: "fake sandbox" }),
    callLLM: async ({ messages }) => {
      const n = llmCalls++;
      log.llmInputs.push(structuredClone(messages));
      await opts.onLLM?.(n);
      const r = replies[Math.min(n, replies.length - 1)]!;
      if (r instanceof Error) throw r;
      return r;
    },
    saveStep: async (s) => void log.saved.push(s.index),
    runTool: async ({ index, call, sandboxId }) => {
      log.tools.push({ index, call, sandboxId });
      return { output: `out ${index}`, isError: false, durationMs: 5 };
    },
    requestApproval: async ({ stepIndex }) => {
      log.approvals.push({ requested: stepIndex });
      return `appr-${stepIndex}`;
    },
    resolveApproval: async ({ status }) => void log.approvals.push({ resolved: status }),
    publishEvent: async ({ event }) => void log.events.push(event),
    finishRun: async (f) => void log.finished.push(f),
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
async function run(acts: Acts, id: string, drive?: (h: Handle) => Promise<void>) {
  const worker = await Worker.create({ connection: env.nativeConnection, taskQueue: "test", workflowBundle, activities: acts });
  return worker.runUntil(async () => {
    const handle = await env.client.workflow.start<typeof agentWorkflow>("agentWorkflow", {
      taskQueue: "test",
      workflowId: id,
      args: [req],
    });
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
          if (n === 0) await handle!.signal(messageSignal, "also add a README");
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

  it("replays its own history deterministically (tools, approval, message)", async () => {
    let handle: Handle | undefined;
    const { acts } = fakes([toolReply(1), pushReply, final()], {
      onLLM: async (n) => {
        if (n === 0) await handle!.signal(messageSignal, "hi");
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
