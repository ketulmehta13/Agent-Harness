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
  | { type: "usage"; tokensIn: number; tokensOut: number; costUsd: number };
