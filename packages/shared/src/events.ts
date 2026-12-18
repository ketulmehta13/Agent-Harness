export type RunStatus =
  | "QUEUED"
  | "RUNNING"
  | "WAITING_APPROVAL"
  /** A thread that answered and waits for the next message. */
  | "IDLE"
  /** The user took over the live desktop; the agent waits for the hand-back. */
  | "TAKEN_OVER"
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
  /** send_to_user: the only output meant for the user (the dashboard's Messages tab). */
  | { type: "user_message"; text: string }
  /** The reviewer model's verdict on a "review"-risk tool call. */
  | { type: "review"; tool: string; verdict: "allow" | "ask_human" | "block"; reason: string }
  /** The model router moved a step to another provider/model (e.g. Groq 429 -> local Ollama). */
  | { type: "model_switch"; step: number; from: string; to: string; reason: string }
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
