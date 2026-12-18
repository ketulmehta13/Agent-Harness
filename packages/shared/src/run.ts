import { z } from "zod";

export type RunSource = "chat" | "cron" | "webhook" | "api";

/** Every trigger (chat, cron, webhook, API) is normalized to this shape before a run starts. */
export type RunRequest = {
  source: RunSource;
  userId: string;
  /** Workspace the run belongs to (feature 16). Absent = the user's personal workspace. */
  workspaceId?: string;
  task: string;
  context?: unknown;
  idempotencyKey: string;
  threadId?: string;
  /** Saved agent config to run with (prompt, model, tools, limits). Absent = harness defaults. */
  agentId?: string;
  /** Task template the task was filled from; its agent settings apply when agentId is absent. */
  templateId?: string;
  /** Uploaded input files (Artifact ids) to attach to the run and copy into its sandbox. */
  fileIds?: string[];
  /** Run in the desktop sandbox (virtual screen + browser) with a live view. Local Docker only. */
  desktop?: boolean;
  /**
   * Fork or replay of an earlier run of the same user. With beforeIndex (a Step index), the steps
   * before it are copied and the model continues from there; without it, the run starts over (replay).
   */
  fork?: { runId: string; beforeIndex?: number };
};

export const RunRequestSchema = z.object({
  source: z.enum(["chat", "cron", "webhook", "api"]),
  userId: z.string().min(1),
  workspaceId: z.string().min(1).optional(),
  task: z.string().min(1),
  context: z.unknown().optional(),
  idempotencyKey: z.string().min(1),
  threadId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  templateId: z.string().min(1).optional(),
  fileIds: z.array(z.string().min(1)).max(5).optional(),
  desktop: z.boolean().optional(),
  fork: z.object({ runId: z.string().min(1), beforeIndex: z.number().int().min(0).optional() }).optional(),
});

/** Validates an external payload and returns it in the exact RunRequest shape (no `undefined` keys). */
export function parseRunRequest(input: unknown): RunRequest {
  const r = RunRequestSchema.parse(input);
  return {
    source: r.source,
    userId: r.userId,
    task: r.task,
    idempotencyKey: r.idempotencyKey,
    ...(r.workspaceId !== undefined ? { workspaceId: r.workspaceId } : {}),
    ...(r.context !== undefined ? { context: r.context } : {}),
    ...(r.threadId !== undefined ? { threadId: r.threadId } : {}),
    ...(r.agentId !== undefined ? { agentId: r.agentId } : {}),
    ...(r.templateId !== undefined ? { templateId: r.templateId } : {}),
    ...(r.fileIds !== undefined ? { fileIds: r.fileIds } : {}),
    ...(r.desktop ? { desktop: true } : {}),
    ...(r.fork ? { fork: { runId: r.fork.runId, ...(r.fork.beforeIndex !== undefined ? { beforeIndex: r.fork.beforeIndex } : {}) } } : {}),
  };
}
