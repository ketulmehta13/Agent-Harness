// Audit log (feature 18): who did what, when, in which workspace; every approval traceable to a user.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { call, insertRun, setupApi, signUp, type Ctx } from "./helpers.js";

const ctx = setupApi();
const H = (ws: string) => ({ "x-workspace-id": ws });
const pending = (approvalId: string) => ({ approvalId, tool: "git_push", input: {}, requestedAtMs: 0, timeoutMs: 1 });

async function teamWith(c: Ctx, email: string, role: "viewer" | "member" | "approver") {
  const owner = await signUp(c, "owner@example.com");
  const ws = (await call(c, "POST", "/workspaces", { token: owner.token, body: { name: "Acme" } })).body.id as string;
  const inv = await call(c, "POST", `/workspaces/${ws}/invites`, { token: owner.token, body: { email, role } });
  const other = await signUp(c, email);
  await call(c, "POST", `/invites/${String(inv.body.url).split("/invite/")[1]}/accept`, { token: other.token });
  return { owner, other, ws };
}

const log = (c: Ctx, token: string, query = "", ws?: string) => call(c, "GET", `/audit${query}`, { token, ...(ws ? { headers: H(ws) } : {}) });

describe("approvals in the audit log", () => {
  it("records who answered, how, and for which call, before the run is signalled", async () => {
    const { owner, other, ws } = await teamWith(ctx, "approver@example.com", "approver");
    await insertRun(ctx, owner.userId, { id: "r1", status: "WAITING_APPROVAL", workspaceId: ws });
    await ctx.db.approval.create({ data: { id: "ap1", runId: "r1", stepIndex: 3, tool: "git_push" } });
    ctx.control.state.pending = pending("ap1");

    const res = await call(ctx, "POST", "/runs/r1/approvals/ap1", { token: other.token, headers: H(ws), body: { approved: true } });
    expect(res.status).toBe(202);
    const row = await ctx.db.auditEvent.findFirstOrThrow({ where: { action: "approval.decide", targetId: "ap1" } });
    expect(row).toMatchObject({
      workspaceId: ws,
      actorId: other.userId,
      actorEmail: "approver@example.com",
      actorType: "user",
      runId: "r1",
      meta: { approved: true, via: "web", tool: "git_push", stepIndex: 3 },
    });
    expect((await ctx.db.approval.findUniqueOrThrow({ where: { id: "ap1" } })).decidedBy).toBe(other.userId);

    // Visible to the owner on /audit, filtered to approvals.
    const seen = await log(ctx, owner.token, "?category=approval", ws);
    expect(seen.body.items).toMatchObject([{ action: "approval.decide", actorEmail: "approver@example.com", runId: "r1" }]);
  });

  it("logs an undelivered answer and clears who answered when the signal fails", async () => {
    const { token, userId } = await signUp(ctx);
    await insertRun(ctx, userId, { id: "r2", status: "WAITING_APPROVAL" });
    await ctx.db.approval.create({ data: { id: "ap2", runId: "r2", stepIndex: 1, tool: "git_push" } });
    ctx.control.state.pending = pending("ap2");
    ctx.control.control.answerApproval = async () => {
      throw new Error("temporal unavailable");
    };
    const res = await call(ctx, "POST", "/runs/r2/approvals/ap2", { token, body: { approved: false } });
    expect(res.status).toBe(500);
    const actions = (await ctx.db.auditEvent.findMany({ where: { targetId: "ap2" }, orderBy: { createdAt: "asc" } })).map((e) => e.action);
    expect(actions).toEqual(["approval.decide", "approval.undelivered"]);
    expect((await ctx.db.approval.findUniqueOrThrow({ where: { id: "ap2" } })).decidedBy).toBeNull();
  });

  it("writes nothing for a refused answer (wrong role, stale approval)", async () => {
    const { owner, other, ws } = await teamWith(ctx, "member@example.com", "member");
    await insertRun(ctx, owner.userId, { id: "r3", status: "WAITING_APPROVAL", workspaceId: ws });
    await ctx.db.approval.create({ data: { id: "ap3", runId: "r3", stepIndex: 1, tool: "git_push" } });
    ctx.control.state.pending = pending("other");
    expect((await call(ctx, "POST", "/runs/r3/approvals/ap3", { token: other.token, headers: H(ws), body: { approved: true } })).status).toBe(403);
    expect((await call(ctx, "POST", "/runs/r3/approvals/ap3", { token: owner.token, headers: H(ws), body: { approved: true } })).status).toBe(409);
    expect(await ctx.db.auditEvent.count({ where: { targetId: "ap3" } })).toBe(0);
  });
});

describe("settings, secrets and membership", () => {
  it("records each change in the right workspace, with names but never secret values", async () => {
    process.env.SECRETS_MASTER_KEY = randomBytes(32).toString("base64");
    try {
      const { owner, other, ws } = await teamWith(ctx, "m@example.com", "member");
      const value = "very-secret-value-123";
      await call(ctx, "PUT", "/secrets/DEPLOY_KEY", { token: owner.token, headers: H(ws), body: { value } });
      await call(ctx, "PATCH", `/workspaces/${ws}/members/${other.userId}`, { token: owner.token, body: { role: "approver" } });
      await call(ctx, "PUT", "/usage/budget", { token: owner.token, body: { dailyBudgetUsd: 5 } });
      await call(ctx, "POST", "/agents", { token: owner.token, headers: H(ws), body: { name: "Bot" } });

      const team = await log(ctx, owner.token, "", ws);
      const actions = team.body.items.map((e: { action: string }) => e.action);
      expect(actions).toEqual(expect.arrayContaining(["workspace.create", "invite.create", "invite.accept", "secret.set", "member.role", "agent.create"]));
      expect(team.body.items.find((e: { action: string }) => e.action === "member.role")).toMatchObject({
        actorId: owner.userId,
        targetId: other.userId,
        meta: { from: "member", to: "approver", email: "m@example.com" },
      });
      expect(team.body.items.find((e: { action: string }) => e.action === "invite.accept")).toMatchObject({ actorId: other.userId });
      expect(JSON.stringify(team.body)).not.toContain(value);
      expect(JSON.stringify(await ctx.db.auditEvent.findMany())).not.toContain(value);
      // An account setting lands in the personal workspace, not the team's.
      expect(actions).not.toContain("budget.update");
      const mine = await log(ctx, owner.token, "?category=settings");
      expect(mine.body.items).toMatchObject([{ action: "budget.update", meta: { dailyBudgetUsd: 5 } }]);
    } finally {
      delete process.env.SECRETS_MASTER_KEY;
    }
  });
});

describe("GET /audit", () => {
  it("is for approvers and owners of the workspace only", async () => {
    const { other, ws } = await teamWith(ctx, "v@example.com", "member");
    expect((await log(ctx, other.token, "", ws)).status).toBe(403);
    const outsider = await signUp(ctx, "x@example.com");
    expect((await log(ctx, outsider.token, "", ws)).status).toBe(403);
    expect((await log(ctx, outsider.token)).body.items).toEqual([]);
  });

  it("filters by action, actor, run and time, and pages newest first", async () => {
    const { token, userId } = await signUp(ctx);
    const ws = `ws_${userId}`;
    const base = Date.parse("2026-01-01T00:00:00Z");
    await ctx.db.auditEvent.createMany({
      data: Array.from({ length: 5 }, (_, i) => ({
        workspaceId: ws,
        actorId: i % 2 ? userId : null,
        actorType: i % 2 ? "user" : "system",
        action: i < 3 ? "run.start" : "secret.use",
        runId: `run-${i}`,
        createdAt: new Date(base + i * 60_000),
      })),
    });
    const page1 = await log(ctx, token, "?limit=2");
    expect(page1.body.items.map((e: { runId: string }) => e.runId)).toEqual(["run-4", "run-3"]);
    const page2 = await log(ctx, token, `?limit=2&cursor=${page1.body.nextCursor}`);
    expect(page2.body.items.map((e: { runId: string }) => e.runId)).toEqual(["run-2", "run-1"]);
    const page3 = await log(ctx, token, `?limit=2&cursor=${page2.body.nextCursor}`);
    expect(page3.body).toMatchObject({ items: [{ runId: "run-0" }], nextCursor: null });

    expect((await log(ctx, token, "?action=secret.use")).body.items).toHaveLength(2);
    expect((await log(ctx, token, "?category=secret")).body.items).toHaveLength(2);
    expect((await log(ctx, token, "?actorId=system")).body.items).toHaveLength(3);
    expect((await log(ctx, token, `?actorId=${userId}`)).body.items).toHaveLength(2);
    expect((await log(ctx, token, "?runId=run-2")).body.items).toHaveLength(1);
    const range = `?from=${new Date(base + 60_000).toISOString()}&to=${new Date(base + 3 * 60_000).toISOString()}`;
    expect((await log(ctx, token, range)).body.items).toHaveLength(3);
    expect((await log(ctx, token, "?category=nope")).status).toBe(400);
    expect((await log(ctx, token, "?limit=500")).status).toBe(400);
  });

  it("is append-only in the database", async () => {
    const { userId } = await signUp(ctx);
    const row = await ctx.db.auditEvent.create({ data: { workspaceId: `ws_${userId}`, actorId: userId, actorType: "user", action: "run.start" } });
    await expect(ctx.db.auditEvent.update({ where: { id: row.id }, data: { action: "run.cancel" } })).rejects.toThrow(/append-only/);
    await expect(ctx.db.auditEvent.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
    await expect(ctx.db.auditEvent.deleteMany({})).rejects.toThrow(/append-only/);
  });
});
