import { prisma } from "@harness/db";
import { sandboxFromEnv } from "@harness/sandbox";
import type { AgentSandbox } from "@harness/sandbox";
import { DEFAULT_ENVIRONMENT } from "../core/agent-core.js";
import { COMMIT_MSG_HOOK, HOOKS_DIR } from "../lib/attribution.js";
import type { GitIdentity } from "./run.js";
import { forgetSandbox, sandboxAllowOut, sandboxFor, withHeartbeat } from "./context.js";

export type SandboxInfo = { sandboxId: string; description: string };

/**
 * Creates the run's sandbox. Only the id goes back into workflow state; every later activity
 * reconnects by id, on whichever worker it lands on (that's what survives a worker crash).
 * Local Docker uses a deterministic name (harness-<runId>), so a retry reuses the container.
 */
export async function createSandbox(input: {
  runId: string;
  allowOut?: string[];
  git?: GitIdentity;
  desktop?: boolean;
  /** A fork starts from the source run's checkpoint: its files and installs are already there. */
  fromSnapshot?: string;
}): Promise<SandboxInfo> {
  // The agent's allowlist wins over SANDBOX_ALLOW_OUT. E2B stores it with the sandbox, so reconnects keep it.
  const sbx = await sandboxFromEnv({
    runId: input.runId,
    allowOut: input.allowOut ?? sandboxAllowOut(),
    ...(input.desktop ? { desktop: true } : {}),
    ...(input.fromSnapshot ? { fromSnapshot: input.fromSnapshot } : {}),
  });
  if (input.git) await setUpGit(sbx, input.git);
  return { sandboxId: sbx.id, description: sbx.describe?.() ?? DEFAULT_ENVIRONMENT };
}

/**
 * Snapshots the sandbox before a risky step (Docker commit / E2B snapshot) and records it, so a fork
 * from a later step can start from these files. Idempotent on (runId, stepIndex): a retry returns the
 * recorded snapshot, and the Docker tag is named after the key, so a repeated commit just moves it.
 */
export async function checkpointSandbox(input: { runId: string; sandboxId: string; stepIndex: number }): Promise<{ snapshotId: string }> {
  const key = { runId_stepIndex: { runId: input.runId, stepIndex: input.stepIndex } };
  const done = await prisma.checkpoint.findUnique({ where: key });
  if (done) return { snapshotId: done.snapshotId };
  const sbx = await sandboxFor(input.sandboxId);
  const snapshotId = await withHeartbeat(() => sbx.checkpoint(`${input.runId}-${input.stepIndex}`));
  await prisma.checkpoint.upsert({ where: key, create: { runId: input.runId, stepIndex: input.stepIndex, snapshotId }, update: { snapshotId } });
  return { snapshotId };
}

/**
 * Git in the sandbox: the agent's configured author, and a global commit-msg hook that strips AI
 * attribution from every commit, including ones made with plain `git commit` in bash.
 * Idempotent (a retried activity just rewrites the same config). Skipped quietly if git isn't installed.
 */
export async function setUpGit(sbx: AgentSandbox, git: GitIdentity): Promise<void> {
  const hook = Buffer.from(COMMIT_MSG_HOOK, "utf8").toString("base64");
  const cmd = [
    "command -v git >/dev/null || exit 0",
    `mkdir -p ${HOOKS_DIR}`,
    `printf %s '${hook}' | base64 -d > ${HOOKS_DIR}/commit-msg`,
    `chmod +x ${HOOKS_DIR}/commit-msg`,
    `git config --global core.hooksPath ${HOOKS_DIR}`,
    `git config --global user.name ${shellQuote(git.name)}`,
    `git config --global user.email ${shellQuote(git.email)}`,
  ].join(" && ");
  const r = await sbx.exec(cmd, { timeoutMs: 30_000 });
  if (r.exitCode !== 0) throw new Error(`git setup in the sandbox failed (exit ${r.exitCode}): ${r.stderr.slice(0, 500)}`);
}

function shellQuote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/**
 * Pauses an idle thread's sandbox (E2B keeps memory + files and stops billing; Docker freezes the
 * container). The workflow calls this only between turns, never mid-turn. Pausing twice is harmless.
 */
export async function pauseSandbox(input: { sandboxId: string }): Promise<void> {
  try {
    await (await sandboxFor(input.sandboxId)).pause();
  } finally {
    // The cached handle points at a paused sandbox: the next use must reconnect (which resumes it).
    forgetSandbox(input.sandboxId);
  }
}

/** Reconnects to a paused sandbox, which resumes it (E2B connect, Docker unpause). Called lazily before the next tool call. */
export async function resumeSandbox(input: { sandboxId: string }): Promise<void> {
  forgetSandbox(input.sandboxId);
  await sandboxFor(input.sandboxId);
}
