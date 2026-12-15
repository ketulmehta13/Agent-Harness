import { Prisma, prisma } from "@harness/db";
import type { Usage } from "@harness/llm";
import type { RunRequest } from "@harness/shared";
import type { ToolPolicy } from "../core/authorize.js";
import { defaultTools } from "../tools/registry.js";
import { forgetSandbox, sandboxFor } from "./context.js";

/** Settings the workflow needs but can't read itself (no env access in workflow code). */
export type RunConfig = { approvalTimeoutMs: number; policy: ToolPolicy };

const DEFAULT_APPROVAL_TIMEOUT_MINUTES = 15;

/**
 * Creates (or, on retry/duplicate, finds) the Run row. Keyed on idempotencyKey, so it's safe to run twice.
 * Returns the run's config. Its result is recorded in workflow history, so a replay sees the same values
 * even if .env changed since: that keeps the workflow deterministic.
 */
export async function startRun(input: { runId: string; req: RunRequest }): Promise<RunConfig> {
  const { runId, req } = input;
  await prisma.run.upsert({
    where: { idempotencyKey: req.idempotencyKey },
    create: {
      id: runId,
      userId: req.userId,
      source: req.source,
      task: req.task,
      idempotencyKey: req.idempotencyKey,
      status: "RUNNING",
      ...(req.threadId ? { threadId: req.threadId } : {}),
    },
    update: { status: "RUNNING" },
  });
  return runConfigFromEnv();
}

export function runConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RunConfig {
  const minutes = Number(env.APPROVAL_TIMEOUT_MINUTES || DEFAULT_APPROVAL_TIMEOUT_MINUTES);
  if (!Number.isFinite(minutes) || minutes <= 0) throw new Error("APPROVAL_TIMEOUT_MINUTES must be a positive number");
  return {
    approvalTimeoutMs: Math.round(minutes * 60_000),
    policy: {
      risks: Object.fromEntries(defaultTools.map((t) => [t.name, t.risk])),
      blocked: (env.BLOCKED_TOOLS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    },
  };
}

export type SaveStepInput = {
  runId: string;
  /** Global step-row index within the run; (runId, index) is unique. */
  index: number;
  kind: "llm" | "tool";
  name?: string;
  input?: unknown;
  output?: unknown;
  durationMs?: number;
};

/** Upsert on (runId, index): a retried activity rewrites the same row instead of adding one (rule 2). */
export async function saveStep(s: SaveStepInput): Promise<void> {
  const data = {
    kind: s.kind,
    name: s.name ?? null,
    input: json(s.input),
    output: json(s.output),
    durationMs: s.durationMs ?? null,
  };
  await prisma.step.upsert({
    where: { runId_index: { runId: s.runId, index: s.index } },
    create: { runId: s.runId, index: s.index, ...data },
    update: data,
  });
}

export type FinishRunInput = {
  runId: string;
  sandboxId?: string;
  status: "COMPLETED" | "FAILED" | "CANCELLED";
  finalText?: string;
  error?: string;
  usage: Usage;
  costUsd: number;
};

/** Records the outcome and kills the sandbox. Idempotent: rewriting the same values and killing twice are harmless. */
export async function finishRun(f: FinishRunInput): Promise<void> {
  await prisma.run.update({
    where: { id: f.runId },
    data: {
      status: f.status,
      finalText: f.finalText ?? null,
      error: f.error ?? null,
      usage: f.usage,
      costUsd: f.costUsd,
      finishedAt: new Date(),
    },
  });
  if (f.sandboxId) {
    try {
      await (await sandboxFor(f.sandboxId)).kill();
    } catch {
      // Already gone (killed earlier, or timed out on E2B): nothing to clean up.
    } finally {
      forgetSandbox(f.sandboxId);
    }
  }
}

function json(v: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  // Prisma needs JsonNull (not undefined/null) to store "no value" in a Json column.
  return v === undefined || v === null ? Prisma.JsonNull : (v as Prisma.InputJsonValue);
}
