export type RunStatus =
  | "QUEUED"
  | "RUNNING"
  | "WAITING_APPROVAL"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

/** Everything observable about a run. Streamed to the dashboard later (Phase 5, Redis + SSE). */
export type RunEvent =
  | { type: "status"; status: RunStatus }
  | { type: "llm"; step: number; text?: string; toolCalls?: { name: string; input: unknown }[] }
  | { type: "stdout"; step: number; chunk: string }
  | { type: "tool_result"; step: number; name: string; output: string; durationMs: number }
  | { type: "approval_needed"; approvalId: string; action: string }
  | { type: "message"; text: string }
  | {
      type: "usage";
      tokensIn: number;
      tokensOut: number;
      costUsd: number;
      /** Share of the run's prompt tokens served from the provider's prompt cache (0..1). */
      cacheHitRate?: number;
    };

/** Redis pub/sub channel carrying one run's RunEvents (JSON). */
export const runChannel = (runId: string) => `run:${runId}`;

/** Temporal task queue shared by the worker and anything that starts runs. */
export const TASK_QUEUE = "agent-harness";

/** Workflow id for a run: derived from the idempotency key, so a duplicate trigger maps to the same run. */
export const runWorkflowId = (idempotencyKey: string) => `run-${idempotencyKey}`;
