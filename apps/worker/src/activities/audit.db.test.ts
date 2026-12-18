// Audit rows the worker writes (feature 18), against real Postgres: once per event however often Temporal
// retries the activity, credited to the person who acted or to the harness.
import { afterAll, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { WORKER_TEST_DATABASE_URL } = await import("../../test/db-url.js");
  process.env.DATABASE_URL = WORKER_TEST_DATABASE_URL;
  process.env.LLM_PROVIDER = "groq";
  process.env.GROQ_API_KEY ||= "test-key-unused";
  delete process.env.DAILY_BUDGET_USD;
  delete (globalThis as { prisma?: unknown }).prisma;
});

const { prisma } = await import("@harness/db");
const { startRun } = await import("./run.js");
const { requestApproval, resolveApproval } = await import("./approvals.js");

const tag = `audit-${Date.now().toString(36)}`;
const users: string[] = [];

async function user(name: string) {
  const u = await prisma.user.create({ data: { email: `${tag}-${name}@example.com`, passwordHash: "x" } });
  users.push(u.id);
  return u;
}
const rows = (where: object) => prisma.auditEvent.findMany({ where, orderBy: { createdAt: "asc" } });

afterAll(async () => {
  await prisma.run.deleteMany({ where: { userId: { in: users } } });
  await prisma.workspace.deleteMany({ where: { id: { in: users.map((u) => `ws_${u}`) } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

describe("worker audit rows", () => {
  it("run.start: once per run across retries; a person for dashboard runs, the harness for cron", async () => {
    const u = await user("start");
    const input = { runId: `${tag}-api`, workflowId: "wf", req: { source: "api" as const, userId: u.id, task: "build it", idempotencyKey: `${tag}-api` } };
    await startRun(input);
    await startRun(input); // Temporal retry
    const started = await rows({ action: "run.start", runId: input.runId });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ actorId: u.id, actorEmail: u.email, actorType: "user", workspaceId: `ws_${u.id}`, meta: { source: "api", task: "build it" } });

    const cron = { runId: `${tag}-cron`, workflowId: "wf", req: { source: "cron" as const, userId: u.id, task: "nightly", idempotencyKey: `${tag}-cron` } };
    await startRun(cron);
    expect((await rows({ action: "run.start", runId: cron.runId }))[0]).toMatchObject({ actorId: null, actorType: "system", meta: { source: "cron", owner: u.id } });
  });

  it("approvals: request and resolution are logged once; an answer is credited to whoever gave it", async () => {
    const owner = await user("owner");
    const approver = await user("approver");
    const runId = `${tag}-ap`;
    await startRun({ runId, workflowId: "wf", req: { source: "api", userId: owner.id, task: "push", idempotencyKey: runId } });

    const id = await requestApproval({ runId, stepIndex: 4, tool: "git_push", input: { remote: "origin" } });
    await requestApproval({ runId, stepIndex: 4, tool: "git_push", input: { remote: "origin" } }); // retry
    // What the API does when someone answers (approval.decide is its own row, tested in the API suite).
    await prisma.approval.update({ where: { id }, data: { decidedBy: approver.id, decidedVia: "telegram" } });
    await resolveApproval({ runId, stepIndex: 4, status: "APPROVED" });
    await resolveApproval({ runId, stepIndex: 4, status: "APPROVED" }); // retry

    const log = await rows({ targetId: id });
    expect(log.map((e) => e.action)).toEqual(["approval.request", "approval.resolve"]);
    expect(log[0]).toMatchObject({ actorId: null, meta: { tool: "git_push", stepIndex: 4 } });
    expect(log[1]).toMatchObject({ actorId: approver.id, actorEmail: approver.email, meta: { outcome: "APPROVED", via: "telegram" } });
  });

  it("a timed-out approval is closed by the harness, not by a person", async () => {
    const owner = await user("timeout");
    const runId = `${tag}-to`;
    await startRun({ runId, workflowId: "wf", req: { source: "api", userId: owner.id, task: "push", idempotencyKey: runId } });
    const id = await requestApproval({ runId, stepIndex: 2, tool: "git_push", input: null });
    await resolveApproval({ runId, stepIndex: 2, status: "TIMED_OUT" });
    const closed = await rows({ targetId: id, action: "approval.resolve" });
    expect(closed).toMatchObject([{ actorId: null, actorType: "system", meta: { outcome: "TIMED_OUT", via: null } }]);
  });
});
