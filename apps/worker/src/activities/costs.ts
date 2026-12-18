// Writes the CostEntry ledger from inside the activity that paid for the call (callLLM, summarizeHistory,
// memoryPass, reviewToolCall), so the workflow needs no extra activity per model call.
import { activityInfo, log } from "@temporalio/activity";
import { prisma } from "@harness/db";
import type { Usage } from "@harness/llm";

export type CostKind = "llm" | "compaction" | "memory" | "review";

export type CostRecord = {
  runId: string | undefined;
  kind: CostKind;
  model: string;
  usage: Usage;
  costUsd: number;
  /** Paid with the user's own key: excluded from their daily budget. */
  byok?: boolean;
};

/**
 * Idempotency key (rule 2): Temporal's run id + this activity's id. A retry of the same activity gets the
 * same key and overwrites its row; after continue-as-new the Temporal run id changes, so keys never collide
 * even though activity ids restart. Outside an activity (scripts, tests) there is no key: nothing is recorded.
 */
export function costKey(): string | null {
  try {
    const info = activityInfo();
    return info.workflowExecution ? `${info.workflowExecution.runId}:${info.activityId}` : null;
  } catch {
    return null;
  }
}

/**
 * Records one model call. Never throws: losing a ledger row is better than failing (and so re-paying for)
 * a model call that already succeeded. The run's own total (Run.costUsd) is still written by the workflow.
 */
export async function recordCost(c: CostRecord, key = costKey()): Promise<void> {
  if (!c.runId || !key) return;
  try {
    const run = await prisma.run.findUnique({ where: { id: c.runId }, select: { userId: true, agentId: true } });
    if (!run) return;
    const data = {
      runId: c.runId,
      userId: run.userId,
      agentId: run.agentId,
      kind: c.kind,
      model: c.model,
      inputTokens: c.usage.inputTokens,
      outputTokens: c.usage.outputTokens,
      cacheReadTokens: c.usage.cacheReadTokens,
      cacheWriteTokens: c.usage.cacheWriteTokens,
      costUsd: c.costUsd,
      byok: c.byok ?? false,
    };
    await prisma.costEntry.upsert({ where: { key }, create: { key, ...data }, update: data });
  } catch (err) {
    try {
      log.warn("cost ledger write failed", { runId: c.runId, error: err instanceof Error ? err.message : String(err) });
    } catch {
      // not in an activity context: nothing to log to
    }
  }
}
