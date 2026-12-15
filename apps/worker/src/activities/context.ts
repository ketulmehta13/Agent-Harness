// Per-process resources for activities: created lazily, reused across activity calls.
// Activities may run on any worker process, so nothing here is run state; run state lives in the workflow.
import { heartbeat } from "@temporalio/activity";
import { providerFromEnv } from "@harness/llm";
import type { ProviderSetup } from "@harness/llm";
import { connectSandboxFromEnv } from "@harness/sandbox";
import type { AgentSandbox } from "@harness/sandbox";
import { Redis } from "ioredis";

let llm: ProviderSetup | undefined;
export function llmSetup(): ProviderSetup {
  llm ??= providerFromEnv();
  return llm;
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
