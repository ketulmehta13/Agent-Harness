import { personalWorkspaceId } from "@harness/db";
import { describe, expect, it } from "vitest";
import { parseVoiceCommand } from "../src/lib/voice-intent.js";
import { call, insertRun, setupApi, signUp, type Ctx } from "./helpers.js";

const ctx = setupApi();

const newKey = async (c: Ctx, token: string, headers: Record<string, string> = {}) => {
  const r = await call(c, "POST", "/voice/keys", { token, body: { name: "Jarvis" }, headers });
  expect(r.status).toBe(201);
  return r.body.key as string;
};
const say = (key: string, text: string) => call(ctx, "POST", "/voice/command", { token: key, body: { text } });
const pending = (approvalId = "ap1") => ({ approvalId, tool: "git_push", input: {}, requestedAtMs: 0, timeoutMs: 60_000 });

describe("parseVoiceCommand", () => {
  it("reads approvals, numbers, status questions and tasks", () => {
    expect(parseVoiceCommand("Jarvis, approve.")).toEqual({ kind: "approve" });
    expect(parseVoiceCommand("approve number two")).toEqual({ kind: "approve", n: 2 });
    expect(parseVoiceCommand("deny the first one")).toEqual({ kind: "deny", n: 1 });
    expect(parseVoiceCommand("no 3")).toEqual({ kind: "deny", n: 3 });
    for (const q of ["what's pending?", "what is pending", "whats running", "is there anything waiting", "any approvals for me", "what needs my approval", "Status."]) {
      expect(parseVoiceCommand(q), q).toEqual({ kind: "status" });
    }
    expect(parseVoiceCommand("hey jarvis start a run to summarize the README")).toEqual({ kind: "start", task: "summarize the README" });
    // A sentence that merely starts with "approve" is a task, never an approval.
    expect(parseVoiceCommand("approve the budget report and email it")).toEqual({ kind: "start", task: "approve the budget report and email it" });
    expect(parseVoiceCommand("Jarvis.")).toEqual({ kind: "empty" });
  });
});

describe("voice endpoint", () => {
  it("starts a run and approves its action with a voice key (Jarvis)", async () => {
    const { token, userId } = await signUp(ctx);
    const key = await newKey(ctx, token);
    expect(key).toMatch(/^hv_/);

    const started = await say(key, "Jarvis, start a run to push the docs fix");
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({ intent: "start", runId: "temporal-run-1" });
    expect(started.body.speech).toContain("push the docs fix");
    const startCall = ctx.control.calls.find((c) => c.op === "start")!;
    expect(startCall.args[0]).toMatchObject({ task: "push the docs fix", userId, workspaceId: personalWorkspaceId(userId) });

    // The worker creates the run and asks for approval before git_push.
    await insertRun(ctx, userId, { id: "temporal-run-1", status: "WAITING_APPROVAL" });
    await ctx.db.approval.create({ data: { id: "ap1", runId: "temporal-run-1", stepIndex: 2, tool: "git_push" } });
    ctx.control.state.pending = pending();

    const status = await say(key, "what's pending");
    expect(status.body.pending).toMatchObject([{ n: 1, approvalId: "ap1", tool: "git_push" }]);
    expect(status.body.speech).toContain("1 approval waiting");

    const ok = await say(key, "approve");
    expect(ok.status).toBe(202);
    expect(ok.body).toMatchObject({ intent: "approve", approvalId: "ap1" });
    expect(ctx.control.calls.find((c) => c.op === "answerApproval")!.args).toEqual(["wf-temporal-run-1", "temporal-run-1", true]);
    expect(await ctx.db.approval.findUnique({ where: { id: "ap1" } })).toMatchObject({ decidedBy: userId, decidedVia: "voice" });
    const row = await ctx.db.auditEvent.findFirst({ where: { action: "approval.decide" } });
    expect(row).toMatchObject({ actorId: userId, meta: { approved: true, via: "voice" } });
  });

  it("asks which one when several approvals wait, and denies by number", async () => {
    const { token, userId } = await signUp(ctx);
    const key = await newKey(ctx, token);
    await insertRun(ctx, userId, { id: "r1", status: "WAITING_APPROVAL" });
    await insertRun(ctx, userId, { id: "r2", status: "WAITING_APPROVAL" });
    await ctx.db.approval.create({ data: { id: "a1", runId: "r1", stepIndex: 1, tool: "git_push", createdAt: new Date(Date.now() - 1000) } });
    await ctx.db.approval.create({ data: { id: "a2", runId: "r2", stepIndex: 1, tool: "send_email" } });
    ctx.control.state.pending = pending("a2");

    const vague = await say(key, "yes");
    expect(vague.status).toBe(409);
    expect(vague.body.needsChoice).toBe(true);
    expect(ctx.control.calls.some((c) => c.op === "answerApproval")).toBe(false);

    expect((await say(key, "deny 7")).status).toBe(404);
    const no = await say(key, "deny number two");
    expect(no.status).toBe(202);
    expect(no.body.approvalId).toBe("a2");
    expect(ctx.control.calls.find((c) => c.op === "answerApproval")!.args[2]).toBe(false);
  });

  it("keeps voice keys to /voice, refuses bad or revoked keys, and never lists the hash", async () => {
    const { token } = await signUp(ctx);
    const key = await newKey(ctx, token);
    expect((await call(ctx, "GET", "/runs", { token: key })).status).toBe(401);
    expect((await call(ctx, "POST", "/voice/keys", { token: key, body: { name: "x" } })).status).toBe(403);
    expect((await say("hv_not-a-real-key", "status")).status).toBe(401);

    const list = await call(ctx, "GET", "/voice/keys", { token });
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).not.toHaveProperty("hash");
    expect(list.body.items[0]).not.toHaveProperty("key");
    expect(key.startsWith(list.body.items[0].prefix)).toBe(true);

    expect((await call(ctx, "DELETE", `/voice/keys/${list.body.items[0].id}`, { token })).status).toBe(204);
    expect((await say(key, "status")).status).toBe(401);
    expect(await ctx.db.auditEvent.count({ where: { action: { in: ["voice_key.create", "voice_key.revoke"] } } })).toBe(2);
  });

  it("applies the key owner's workspace role: a viewer can't start, a member can't approve", async () => {
    const owner = await signUp(ctx, "owner@example.com");
    const ws = await call(ctx, "POST", "/workspaces", { token: owner.token, body: { name: "Team" } });
    const wsId = ws.body.id as string;
    const viewer = await signUp(ctx, "viewer@example.com");
    const member = await signUp(ctx, "member@example.com");
    await ctx.db.membership.create({ data: { workspaceId: wsId, userId: viewer.userId, role: "viewer" } });
    await ctx.db.membership.create({ data: { workspaceId: wsId, userId: member.userId, role: "member" } });
    const h = { "X-Workspace-Id": wsId };

    // Viewers can't even create a key (it could never start a run).
    expect((await call(ctx, "POST", "/voice/keys", { token: viewer.token, body: { name: "J" }, headers: h })).status).toBe(403);
    const memberKey = await newKey(ctx, member.token, h);
    expect((await say(memberKey, "run the tests")).status).toBe(202);
    expect(ctx.control.calls.find((c) => c.op === "start")!.args[0]).toMatchObject({ workspaceId: wsId });
    expect((await say(memberKey, "approve")).status).toBe(403);

    // Demoted to viewer later: the same key can no longer start runs.
    await ctx.db.membership.updateMany({ where: { workspaceId: wsId, userId: member.userId }, data: { role: "viewer" } });
    expect((await say(memberKey, "run the tests again")).status).toBe(403);
    // Removed from the workspace: the key stops working.
    await ctx.db.membership.deleteMany({ where: { workspaceId: wsId, userId: member.userId } });
    expect((await say(memberKey, "status")).status).toBe(403);
  });

  it("refuses to start over the daily budget, and repeats nothing for a retried key", async () => {
    const { token, userId } = await signUp(ctx);
    const key = await newKey(ctx, token);
    const first = await call(ctx, "POST", "/voice/runs", { token: key, body: { task: "t", idempotencyKey: "k1" } });
    expect(first.status).toBe(202);
    await insertRun(ctx, userId, { id: first.body.runId });
    await ctx.db.run.update({ where: { id: first.body.runId }, data: { idempotencyKey: `${userId}:voice:k1` } });
    const again = await call(ctx, "POST", "/voice/runs", { token: key, body: { task: "t", idempotencyKey: "k1" } });
    expect(again.body).toMatchObject({ duplicate: true, runId: first.body.runId });

    await ctx.db.user.update({ where: { id: userId }, data: { dailyBudgetUsd: 0.01 } });
    await ctx.db.costEntry.create({
      data: { key: "c1", runId: first.body.runId, userId, kind: "llm", model: "m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 1 },
    });
    expect((await say(key, "do another thing")).status).toBe(402);
  });
});
