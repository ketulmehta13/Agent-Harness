import { E2BSandbox } from "./e2b.js";
import { LocalDockerSandbox } from "./local-docker.js";
import type { AgentSandbox } from "./sandbox.js";

export type SandboxKind = "local" | "e2b";

export type SandboxFromEnvOptions = {
  /** Egress allowlist (E2B only). LocalDockerSandbox is always network-less in dev. */
  allowOut?: string[];
  env?: NodeJS.ProcessEnv;
};

/** SANDBOX=local (default, Docker) | e2b (needs E2B_API_KEY). */
export async function sandboxFromEnv(opts: SandboxFromEnvOptions = {}): Promise<AgentSandbox> {
  const env = opts.env ?? process.env;
  const kind = env.SANDBOX || "local";
  if (kind === "local") return LocalDockerSandbox.create();
  if (kind === "e2b") {
    if (!env.E2B_API_KEY) throw new Error("SANDBOX=e2b but E2B_API_KEY is empty. Add it to .env.");
    return E2BSandbox.create(opts.allowOut ? { allowOut: opts.allowOut } : {});
  }
  throw new Error(`Unknown SANDBOX "${kind}". Use "local" or "e2b".`);
}
