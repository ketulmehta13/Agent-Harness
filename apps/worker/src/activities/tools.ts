import { loadSecrets, MissingSecrets, prisma, recordAudit, secretNames } from "@harness/db";
import { runChannel } from "@harness/shared";
import type { RunEvent, ToolCall } from "@harness/shared";
import { executeToolCall } from "../tools/execute.js";
import type { ToolOutcome } from "../tools/execute.js";
import type { McpToolDef } from "../tools/mcp-types.js";
import { toolsWith } from "../tools/registry.js";
import { llmSetup, redisClient, sandboxFor, withHeartbeat } from "./context.js";

export type RunToolInput = {
  runId: string;
  userId: string;
  /** Redis channel key for live stdout (see publishEvent). */
  workflowId: string;
  sandboxId: string;
  /** Model step this call belongs to (for events and the overflow-file name). */
  step: number;
  /** Global step-row index: (runId, index) is the idempotency key `runId:stepIndex`. */
  index: number;
  call: ToolCall;
  /** Connector tools this call may need (the one being called, or all of them for get_tool_details). */
  mcpTools?: McpToolDef[];
};

/**
 * Runs one tool call in the run's sandbox, at most once per (runId, index) as far as we can tell:
 * - Temporal never re-runs an activity whose completion is in history (the common crash case).
 * - If the activity is retried after it already finished and saved (crash between saving and
 *   reporting to Temporal), the saved result is returned instead of running the command again.
 * The remaining window (crash mid-command, before saving) re-runs it: at-least-once, documented.
 */
export async function runTool(input: RunToolInput): Promise<ToolOutcome> {
  const { runId, index, step, call } = input;

  const done = await prisma.step.findUnique({ where: { runId_index: { runId, index } } });
  if (done?.output && typeof done.output === "object") return done.output as unknown as ToolOutcome;

  const sandbox = await sandboxFor(input.sandboxId);
  // Workspace secrets (feature 17), decrypted only when a tool call declares it needs them.
  const ws = (await prisma.run.findUnique({ where: { id: runId }, select: { workspaceId: true } }))?.workspaceId;
  // Every decrypt is audited (names only), including refused ones: secret access is traceable to a run.
  const auditUse = (names: string[], missing?: string[]) =>
    recordAudit(prisma, {
      action: "secret.use",
      workspaceId: ws ?? null,
      actorId: null,
      runId,
      targetType: "run",
      targetId: runId,
      dedupeKey: `secret.use:${runId}:${index}`,
      meta: { names, tool: call.name, owner: input.userId, ...(missing ? { refused: true, missing } : {}) },
    });
  const secrets = ws
    ? {
        names: () => secretNames(prisma, ws),
        load: async (names: string[]) => {
          try {
            const values = await loadSecrets(prisma, ws, names);
            await auditUse(names);
            return values;
          } catch (err) {
            if (err instanceof MissingSecrets) await auditUse(names, err.names);
            throw err;
          }
        },
      }
    : undefined;

  const redis = redisClient();
  const publish = (e: RunEvent) => void redis.publish(runChannel(input.workflowId), JSON.stringify(e)).catch(() => {});

  const outcome = await withHeartbeat(() =>
    executeToolCall(
      call,
      toolsWith(input.mcpTools ?? []),
      sandbox,
      // Live stdout goes straight to Redis: streaming through workflow history would bloat it.
      { runId, userId: input.userId, step, index, emit: publish, onStdout: (chunk) => publish({ type: "stdout", step, chunk }), ...(secrets ? { secrets } : {}) },
      llmSetup().maxToolOutputChars,
    ),
  );

  await prisma.step.upsert({
    where: { runId_index: { runId, index } },
    create: { runId, index, kind: "tool", name: call.name, input: { id: call.id, input: call.input } as never, output: outcome, durationMs: outcome.durationMs },
    update: { output: outcome, durationMs: outcome.durationMs },
  });
  return outcome;
}
