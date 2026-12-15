// Workflow tests on Temporal's time-skipping test server with fake activities (no LLM, DB, Redis or
// sandbox). The replay test proves the workflow code is deterministic: re-running it against its own
// recorded history must issue the exact same commands, which is what crash recovery relies on.
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { ApplicationFailure } from "@temporalio/activity";
import { bundleWorkflowCode, DefaultLogger, Runtime, Worker, type WorkflowBundle } from "@temporalio/worker";
import type { RunEvent, RunRequest, ToolCall } from "@harness/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type * as activities from "../activities/index.js";
import type { agentWorkflow } from "./agent.js";

const workflowsPath = fileURLToPath(new URL("./index.ts", import.meta.url));
const usage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 };
const req: RunRequest = { source: "api", userId: "u", task: "do it", idempotencyKey: "k" };

type Acts = typeof activities;
type LLMReply = Awaited<ReturnType<Acts["callLLM"]>>;

const toolReply = (n: number): LLMReply => ({
  type: "tool_calls",
  calls: [{ id: `c${n}`, name: "bash", input: { command: `echo ${n}` } }],
  usage,
  model: "fake",
  costUsd: 0.01,
});
const finalReply: LLMReply = { type: "final", text: "done", usage, model: "fake", costUsd: 0.01 };

/** Fake activities that record every call. `replies` scripts callLLM (the last one repeats). */
function fakes(replies: (LLMReply | Error)[]) {
  const log = {
    saved: [] as number[],
    tools: [] as { index: number; call: ToolCall; sandboxId: string }[],
    events: [] as RunEvent[],
    finished: [] as Parameters<Acts["finishRun"]>[0][],
  };
  let llmCalls = 0;
  const acts: Acts = {
    startRun: async () => {},
    createSandbox: async () => ({ sandboxId: "sbx-1", description: "fake sandbox" }),
    callLLM: async () => {
      const r = replies[Math.min(llmCalls++, replies.length - 1)]!;
      if (r instanceof Error) throw r;
      return r;
    },
    saveStep: async (s) => void log.saved.push(s.index),
    runTool: async ({ index, call, sandboxId }) => {
      log.tools.push({ index, call, sandboxId });
      return { output: `out ${index}`, isError: false, durationMs: 5 };
    },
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

async function run(acts: Acts, id: string) {
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: "test",
    workflowBundle,
    activities: acts,
  });
  return worker.runUntil(async () => {
    const handle = await env.client.workflow.start<typeof agentWorkflow>("agentWorkflow", {
      taskQueue: "test",
      workflowId: id,
      args: [req],
    });
    return { result: await handle.result(), history: await handle.fetchHistory() };
  });
}

describe("agentWorkflow", () => {
  it("runs tools, saves steps with unique indexes, and completes", async () => {
    const { acts, log } = fakes([toolReply(1), toolReply(2), finalReply]);
    const { result } = await run(acts, "wf-happy");

    expect(result.status).toBe("COMPLETED");
    expect(result.finalText).toBe("done");
    expect(result.steps).toBe(3);
    expect(result.costUsd).toBeCloseTo(0.03);
    // llm0 tool1 llm2 tool3 llm4: one shared counter, so (runId, index) never collides.
    expect(log.saved).toEqual([0, 2, 4]);
    expect(log.tools.map((t) => t.index)).toEqual([1, 3]);
    expect(log.tools.every((t) => t.sandboxId === "sbx-1")).toBe(true);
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

  it("replays its own history deterministically", async () => {
    const { acts } = fakes([toolReply(1), toolReply(2), finalReply]);
    const { history } = await run(acts, "wf-replay");
    // Throws DeterminismViolationError if the code would take a different path on replay.
    await Worker.runReplayHistory({ workflowBundle }, history, "wf-replay");
  }, 60_000);
});
