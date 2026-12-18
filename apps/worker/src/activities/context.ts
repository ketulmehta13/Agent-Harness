// Per-process resources for activities: created lazily, reused across activity calls.
// Activities may run on any worker process, so nothing here is run state; run state lives in the workflow.
import { createHash } from "node:crypto";
import { heartbeat, log } from "@temporalio/activity";
import { loadLlmKey, prisma } from "@harness/db";
import { byokEnv, providerFromEnv, providerKind } from "@harness/llm";
import type { ProviderSetup } from "@harness/llm";
import { connectSandboxFromEnv } from "@harness/sandbox";
import type { AgentSandbox } from "@harness/sandbox";
import { Redis } from "ioredis";

let llm: ProviderSetup | undefined;
export function llmSetup(): ProviderSetup {
  llm ??= providerFromEnv();
  return llm;
}

export type RunLLM = ProviderSetup & { /** Paid with the run owner's own key (feature 15): ledger rows say so. */ byok: boolean };

// Providers built from users' keys, by user + key fingerprint (a changed key builds a new one). Small and
// bounded: clearing it only costs a rebuild. The key is never logged; the map holds it only inside clients.
const byokProviders = new Map<string, ProviderSetup>();
const BYOK_CACHE_MAX = 200;

/**
 * The provider for a model call on behalf of a run: the run owner's own key for the configured provider
 * when they saved one, else the server's. No runId (scripts, tests) = the server's.
 * A key that can't be decrypted (SECRETS_MASTER_KEY missing or changed) falls back to the server's key
 * with a warning, and that spend then counts against the budget like any other.
 */
export async function llmForRun(runId: string | undefined): Promise<RunLLM> {
  const server = { ...llmSetup(), byok: false };
  if (!runId) return server;
  const run = await prisma.run.findUnique({ where: { id: runId }, select: { userId: true } });
  if (!run) return server;
  let key: string | null;
  try {
    key = await loadLlmKey(prisma, run.userId, providerKind());
  } catch (err) {
    warn("user LLM key unreadable, using the server key", { runId, error: err instanceof Error ? err.message : String(err) });
    return server;
  }
  if (!key) return server;
  const id = `${run.userId}:${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;
  let setup = byokProviders.get(id);
  if (!setup) {
    if (byokProviders.size >= BYOK_CACHE_MAX) byokProviders.clear();
    setup = providerFromEnv(byokEnv(process.env, key));
    byokProviders.set(id, setup);
  }
  return { ...setup, label: `${setup.label} (your key)`, byok: true };
}

function warn(msg: string, meta: Record<string, unknown>) {
  try {
    log.warn(msg, meta);
  } catch {
    // outside an activity: nowhere to log
  }
}

let redis: Redis | undefined;
export function redisClient(): Redis {
  redis ??= new Redis(process.env.REDIS_URL || "redis://localhost:6379", { maxRetriesPerRequest: 3 });
  return redis;
}

/** E2B egress allowlist from env (comma-separated). Empty = no network. */
export function sandboxAllowOut(): string[] {
  return (process.env.SANDBOX_ALLOW_OUT ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

// sandboxId -> connected handle. A restarted worker starts empty and simply reconnects by id.
const sandboxes = new Map<string, Promise<AgentSandbox>>();
export function sandboxFor(sandboxId: string): Promise<AgentSandbox> {
  let s = sandboxes.get(sandboxId);
  if (!s) {
    s = connectSandboxFromEnv(sandboxId, { allowOut: sandboxAllowOut() });
    // Don't cache failures: the next attempt should try again.
    s.catch(() => sandboxes.delete(sandboxId));
    sandboxes.set(sandboxId, s);
  }
  return s;
}
export function forgetSandbox(sandboxId: string): void {
  sandboxes.delete(sandboxId);
}

/**
 * Heartbeat while a long activity runs. With a heartbeatTimeout set, Temporal notices a dead worker
 * within seconds (instead of waiting for startToCloseTimeout) and retries the activity elsewhere.
 */
export async function withHeartbeat<T>(fn: () => Promise<T>, everyMs = 5_000): Promise<T> {
  heartbeat();
  const timer = setInterval(() => heartbeat(), everyMs);
  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}
