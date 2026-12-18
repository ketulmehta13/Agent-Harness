import { E2BSandbox } from "./e2b.js";
import { DESKTOP_IMAGE, HARNESS_IMAGE, imageExists, LocalDockerSandbox } from "./local-docker.js";
import type { AgentSandbox } from "./sandbox.js";

export type SandboxKind = "local" | "e2b";

export type SandboxFromEnvOptions = {
  /** Deterministic name/metadata so retries can find the same sandbox (local Docker reuses it). */
  runId?: string;
  /** Egress allowlist (E2B only). LocalDockerSandbox is always network-less in dev. */
  allowOut?: string[];
  env?: NodeJS.ProcessEnv;
  /** Desktop sandbox with a live view (local Docker only; needs pnpm sandbox:build:desktop). */
  desktop?: boolean;
  /** Start from a checkpoint (Docker image tag / E2B snapshot id) instead of a fresh sandbox. */
  fromSnapshot?: string;
};

/** SANDBOX=local (default, Docker) | e2b (needs E2B_API_KEY). */
export async function sandboxFromEnv(opts: SandboxFromEnvOptions = {}): Promise<AgentSandbox> {
  const env = opts.env ?? process.env;
  const kind = env.SANDBOX || "local";
  if (kind === "local") {
    if (opts.fromSnapshot) {
      return LocalDockerSandbox.create({ ...(opts.runId ? { name: `harness-${opts.runId}` } : {}), image: opts.fromSnapshot, ...(opts.desktop ? { desktop: true } : {}) });
    }
    if (opts.desktop) {
      if (!(await imageExists(DESKTOP_IMAGE))) throw new Error(`${DESKTOP_IMAGE} not found. Build it once: pnpm sandbox:build:desktop`);
      return LocalDockerSandbox.create({ ...(opts.runId ? { name: `harness-${opts.runId}` } : {}), desktop: true });
    }
    return LocalDockerSandbox.create({
      ...(opts.runId ? { name: `harness-${opts.runId}` } : {}),
      image: await localImage(env),
    });
  }
  if (kind === "e2b") {
    // E2B has its own desktop template and stream; not wired up here (no paid features, local first).
    if (opts.desktop) throw new Error("Desktop runs need SANDBOX=local for now (live view is local Docker only).");
    if (!env.E2B_API_KEY) throw new Error("SANDBOX=e2b but E2B_API_KEY is empty. Add it to .env.");
    return E2BSandbox.create({
      ...(opts.fromSnapshot ? { template: opts.fromSnapshot } : {}),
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

let warned = false;
/** SANDBOX_IMAGE, else the harness image (has git), else plain python:3.12-slim with a one-time warning. */
async function localImage(env: NodeJS.ProcessEnv): Promise<string> {
  if (env.SANDBOX_IMAGE) return env.SANDBOX_IMAGE;
  if (await imageExists(HARNESS_IMAGE)) return HARNESS_IMAGE;
  if (!warned) {
    warned = true;
    console.warn(`[sandbox] ${HARNESS_IMAGE} not found; using python:3.12-slim (no git). Build it: pnpm sandbox:build`);
  }
  return "python:3.12-slim";
}
