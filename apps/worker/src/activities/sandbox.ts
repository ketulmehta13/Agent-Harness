import { sandboxFromEnv } from "@harness/sandbox";
import { DEFAULT_ENVIRONMENT } from "../core/agent-core.js";
import { sandboxAllowOut } from "./context.js";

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
