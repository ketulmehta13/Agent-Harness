// The durable agent loop. Runs inside Temporal's deterministic sandbox (harness rule 1):
// no I/O, no Node APIs, no real clock or randomness. Every side effect is an activity, and each
// activity's result is recorded in workflow history. After a crash, Temporal replays this function
// from the top on a new worker, feeding back the recorded results instead of re-running activities,
// so execution resumes exactly where it stopped.
import { ActivityFailure, proxyActivities, workflowInfo } from "@temporalio/workflow";
import type { Usage } from "@harness/llm";
import type { Msg, RunEvent, RunRequest, ToolResult } from "@harness/shared";
import type * as activities from "../activities/index.js";
import {
  addUsage,
  checkSpend,
  DEFAULT_LIMITS,
  emptyUsage,
  firstMessage,
  systemPrompt,
  tokensIn,
} from "../core/agent-core.js";

export type RunResult = {
  status: "COMPLETED" | "FAILED";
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

export async function agentWorkflow(req: RunRequest): Promise<RunResult> {
  // The workflow id is derived from the idempotency key, so it doubles as a stable run id.
  const runId = workflowInfo().workflowId;
  const limits = DEFAULT_LIMITS;
  // Date.now() here is Temporal's deterministic workflow clock (replays return the recorded time).
  const startedAt = Date.now();

  const usage = emptyUsage();
  let cost = 0;
  let step = 0;
  /** Next Step-row index; (runId, index) is the idempotency key for saveStep/runTool. */
  let index = 0;
  let sandboxId: string | undefined;

  // Events are best-effort: a Redis hiccup must never fail the run.
  const emit = async (event: RunEvent) => {
    try {
      await events.publishEvent({ runId, event });
    } catch {
      /* already retried by Temporal */
    }
  };

  const finish = async (status: RunResult["status"], extra: { finalText?: string; error?: string }): Promise<RunResult> => {
    if (extra.error !== undefined) await emit({ type: "message", text: `Run failed: ${extra.error}` });
    await db.finishRun({ runId, status, usage, costUsd: cost, ...extra, ...(sandboxId ? { sandboxId } : {}) });
    await emit({ type: "status", status });
    return { status, ...extra, steps: step, usage, costUsd: cost };
  };

  try {
    await db.startRun({ runId, req });
    await emit({ type: "status", status: "RUNNING" });

    const sbx = await sandboxes.createSandbox({ runId });
    sandboxId = sbx.sandboxId; // workflow state: replay restores it; activities reconnect with it
    const system = systemPrompt(sbx.description);
    const messages: Msg[] = [{ role: "user", content: firstMessage(req.task, req.context, startedAt) }];

    while (step < limits.maxSteps) {
      if (Date.now() - startedAt > limits.maxWallMs) {
        return await finish("FAILED", { error: `wall time limit (${limits.maxWallMs} ms) exceeded` });
      }
      step++;

      const res = await llm.callLLM({ system, messages });
      addUsage(usage, res.usage);
      cost += res.costUsd;
      await db.saveStep({
        runId,
        index: index++,
        kind: "llm",
        name: res.model,
        input: { step },
        output: res.type === "final" ? { text: res.text } : { text: res.text ?? null, calls: res.calls },
      });
      await emit({ type: "usage", tokensIn: tokensIn(usage), tokensOut: usage.outputTokens, costUsd: cost });

      if (res.type === "final") {
        await emit({ type: "llm", step, text: res.text });
        return await finish("COMPLETED", { finalText: res.text });
      }

      await emit({
        type: "llm",
        step,
        ...(res.text ? { text: res.text } : {}),
        toolCalls: res.calls.map((c) => ({ name: c.name, input: c.input })),
      });
      messages.push({
        role: "assistant",
        ...(res.text ? { text: res.text } : {}),
        toolCalls: res.calls,
        providerData: res.providerData,
      });

      const overLimit = checkSpend(limits, usage, cost);
      if (overLimit) return await finish("FAILED", { error: overLimit });

      const results: ToolResult[] = [];
      for (const call of res.calls) {
        const out = await tools.runTool({ runId, sandboxId, step, index: index++, call });
        await emit({ type: "tool_result", step, name: call.name, output: out.output, durationMs: out.durationMs });
        results.push({ toolCallId: call.id, output: out.output, isError: out.isError });
      }
      messages.push({ role: "tool", results });
    }
    return await finish("FAILED", { error: `step limit (${limits.maxSteps}) reached without a final answer` });
  } catch (err) {
    return await finish("FAILED", { error: failureMessage(err) });
  }
}

/** Activity failures wrap the real error as `cause`; surface that, not "Activity task failed". */
function failureMessage(err: unknown): string {
  if (err instanceof ActivityFailure && err.cause) return err.cause.message;
  return err instanceof Error ? err.message : String(err);
}
