import { E2BSandbox } from "./e2b.js";
import { LocalDockerSandbox } from "./local-docker.js";
import type { AgentSandbox } from "./sandbox.js";

export type SandboxKind = "local" | "e2b";

export type SandboxFromEnvOptions = {
  /** Deterministic name/metadata so retries can find the same sandbox (local Docker reuses it). */
  runId?: string;
  /** Egress allowlist (E2B only). LocalDockerSandbox is always network-less in dev. */
  allowOut?: string[];
  env?: NodeJS.ProcessEnv;
};

/** SANDBOX=local (default, Docker) | e2b (needs E2B_API_KEY). */
export async function sandboxFromEnv(opts: SandboxFromEnvOptions = {}): Promise<AgentSandbox> {
  const env = opts.env ?? process.env;
  const kind = env.SANDBOX || "local";
  if (kind === "local") return LocalDockerSandbox.create(opts.runId ? { name: `harness-${opts.runId}` } : {});
  if (kind === "e2b") {
    if (!env.E2B_API_KEY) throw new Error("SANDBOX=e2b but E2B_API_KEY is empty. Add it to .env.");
    return E2BSandbox.create({
      ...(opts.allowOut ? { allowOut: opts.allowOut } : {}),
      ...(opts.runId ? { metadata: { runId: opts.runId } } : {}),
    });
  }
  throw new Error(`Unknown SANDBOX "${kind}". Use "local" or "e2b".`);
}

/** Reattach to an existing sandbox by id: how activities on any worker find the run's sandbox. */
export async function connectSandboxFromEnv(
  sandboxId: string,
  opts: { allowOut?: string[]; env?: NodeJS.ProcessEnv } = {},
): Promise<AgentSandbox> {
  const kind = (opts.env ?? process.env).SANDBOX || "local";
  if (kind === "local") return LocalDockerSandbox.connect(sandboxId);
  if (kind === "e2b") return E2BSandbox.connect(sandboxId, opts.allowOut ?? []);
  throw new Error(`Unknown SANDBOX "${kind}". Use "local" or "e2b".`);
}
