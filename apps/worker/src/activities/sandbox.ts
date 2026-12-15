import { sandboxFromEnv } from "@harness/sandbox";
import { DEFAULT_ENVIRONMENT } from "../core/agent-core.js";
import { forgetSandbox, sandboxAllowOut, sandboxFor } from "./context.js";

export type SandboxInfo = { sandboxId: string; description: string };

/**
 * Creates the run's sandbox. Only the id goes back into workflow state; every later activity
 * reconnects by id, on whichever worker it lands on (that's what survives a worker crash).
 * Local Docker uses a deterministic name (harness-<runId>), so a retry reuses the container.
 */
export async function createSandbox(input: { runId: string; allowOut?: string[] }): Promise<SandboxInfo> {
  // The agent's allowlist wins over SANDBOX_ALLOW_OUT. E2B stores it with the sandbox, so reconnects keep it.
  const sbx = await sandboxFromEnv({ runId: input.runId, allowOut: input.allowOut ?? sandboxAllowOut() });
  return { sandboxId: sbx.id, description: sbx.describe?.() ?? DEFAULT_ENVIRONMENT };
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
