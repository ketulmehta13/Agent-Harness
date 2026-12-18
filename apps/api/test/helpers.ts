// Test harness for the API: the real app and a real Postgres (harness_test), with Temporal and Redis
// replaced by in-memory fakes that record calls. Each test gets an empty database.
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { personalWorkspaceId, PrismaClient } from "@harness/db";
import type { PendingApproval } from "@harness/worker";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { createApp } from "../src/app.js";
import type { ApiConfig } from "../src/config.js";
import { tokenSigner } from "../src/lib/jwt.js";
import type { TelegramApi } from "../src/lib/telegram.js";
import type { RunControl, ScheduleInput } from "../src/services/control.js";
import type { EventBus } from "../src/services/events.js";
import { ensureTemplates } from "../src/services/templates.js";
import { TEST_DATABASE_URL } from "./db-url.js";

export const WEB_ORIGIN = "http://localhost:3000";
export const WEBHOOK_SECRET = "test-webhook-secret";

export function fakeControl() {
  const calls: { op: string; args: unknown[] }[] = [];
  const state = {
    active: true,
    pending: null as PendingApproval | null,
    runId: "temporal-run-1",
    schedules: new Map<string, ScheduleInput>(),
  };
  const rec = (op: string, ...args: unknown[]) => void calls.push({ op, args });
  const control: RunControl = {
    start: async (req, opts) => (rec("start", req, opts), { runId: state.runId }),
    isActive: async () => state.active,
    message: async (...a) => rec("message", ...a),
    pendingApproval: async () => state.pending,
    answerApproval: async (...a) => rec("answerApproval", ...a),
    stop: async (...a) => rec("stop", ...a),
    takeOver: async (...a) => rec("takeOver", ...a),
    handBack: async (...a) => rec("handBack", ...a),
    createSchedule: async (s) => void state.schedules.set(s.id, s),
    listSchedules: async (userId) =>
      [...state.schedules.values()]
        .filter((s) => s.userId === userId)
        .map((s) => ({ id: s.id, task: s.req.task, paused: false, ...(s.cron ? { cron: s.cron } : {}) })),
    scheduleOwner: async (id) => state.schedules.get(id)?.userId ?? null,
    deleteSchedule: async (id) => void state.schedules.delete(id),
  };
  return { control, calls, state };
}

/** Records what the API would send to Telegram. */
export function fakeTelegram() {
  const sent: { op: string; args: unknown[] }[] = [];
  const api: TelegramApi = {
    answerCallback: async (...a) => void sent.push({ op: "answerCallback", args: a }),
    sendMessage: async (...a) => void sent.push({ op: "sendMessage", args: a }),
    clearButtons: async (...a) => void sent.push({ op: "clearButtons", args: a }),
  };
  return { api, sent };
}

export function fakeBus() {
  const listeners = new Map<string, Set<(d: string) => void>>();
  const bus: EventBus = {
    async subscribe(channel, fn) {
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set.add(fn));
      return async () => void set.delete(fn);
    },
  };
  const emit = (channel: string, event: unknown) => listeners.get(channel)?.forEach((fn) => fn(JSON.stringify(event)));
  const count = (channel: string) => listeners.get(channel)?.size ?? 0;
  return { bus, emit, count };
}

/** Starts the app once per test file; resets the DB and fakes before each test. */
export function setupApi(configOverrides: Partial<ApiConfig> = {}) {
  // A DAILY_BUDGET_USD from the shell would block runs in unrelated tests; budget tests set it per user.
  delete process.env.DAILY_BUDGET_USD;
  const db = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  const config: ApiConfig = {
    jwtSecret: "test-secret-that-is-at-least-32-chars-long",
    port: 0,
    webOrigin: WEB_ORIGIN,
    githubWebhookSecret: WEBHOOK_SECRET,
    ...configOverrides,
  };
  const ctx = {
    db,
    config,
    base: "",
    control: fakeControl(),
    events: fakeBus(),
    telegram: fakeTelegram(),
    /** Background work started by requests (webhooks); await before asserting on it. */
    background: [] as Promise<unknown>[],
  };
  let server: Server;

  beforeAll(async () => {
    await ensureTemplates(db);
    // The fakes are looked up through ctx on every call, so beforeEach can replace them.
    const app = createApp({
      db,
      config,
      tokens: tokenSigner(config.jwtSecret),
      control: new Proxy({} as RunControl, { get: (_t, k) => ctx.control.control[k as keyof RunControl] }),
      events: { subscribe: (c, fn) => ctx.events.bus.subscribe(c, fn) },
      track: (p) => void ctx.background.push(p),
      telegram: new Proxy({} as TelegramApi, { get: (_t, k) => ctx.telegram.api[k as keyof TelegramApi] }),
    });
    server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    ctx.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(async () => {
    await db.$executeRawUnsafe(`TRUNCATE "Approval", "Step", "Run", "Agent", "User", "CostEntry", "Connector", "Artifact", "MemoryFact", "MemoryEvent", "UserSkill", "AuditEvent" CASCADE`);
    // Row delete, not TRUNCATE CASCADE: that would also empty Template (built-ins have a nullable workspace FK).
    await db.workspace.deleteMany({});
    ctx.control = fakeControl();
    ctx.events = fakeBus();
    ctx.telegram = fakeTelegram();
    ctx.background = [];
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await db.$disconnect();
  });

  return ctx;
}

export type Ctx = ReturnType<typeof setupApi>;

/** fetch against the test server; JSON in, JSON (or text) out. */
export async function call(ctx: Ctx, method: string, path: string, opts: { body?: unknown; token?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(ctx.base + path, {
    method,
    headers: {
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...opts.headers,
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: body as Record<string, any>, headers: res.headers }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Registers a user and returns its token and id. */
export async function signUp(ctx: Ctx, email = "a@example.com") {
  const r = await call(ctx, "POST", "/auth/register", { body: { email, password: "correct horse" } });
  return { token: r.body.token as string, userId: r.body.user.id as string };
}

/** Inserts a Run row as the worker would. */
export function insertRun(ctx: Ctx, userId: string, over: Partial<{ id: string; workspaceId: string; status: "RUNNING" | "COMPLETED" | "WAITING_APPROVAL" | "FAILED"; agentId: string; createdAt: Date }> = {}) {
  const id = over.id ?? `run-${Math.random().toString(36).slice(2)}`;
  return ctx.db.run.create({
    data: {
      id,
      workflowId: `wf-${id}`,
      userId,
      workspaceId: over.workspaceId ?? personalWorkspaceId(userId),
      source: "api",
      task: "t",
      idempotencyKey: `key-${id}`,
      status: over.status ?? "RUNNING",
      ...(over.agentId ? { agentId: over.agentId } : {}),
      ...(over.createdAt ? { createdAt: over.createdAt } : {}),
    },
  });
}
