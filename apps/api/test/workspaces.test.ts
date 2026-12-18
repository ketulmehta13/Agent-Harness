// Teams and roles (feature 16): workspaces, invite links, and the role checks on runs and approvals.
import type { Role } from "@harness/shared/workspace";
import { describe, expect, it } from "vitest";
import { call, insertRun, setupApi, signUp, type Ctx } from "./helpers.js";

const ctx = setupApi();
const H = (ws: string) => ({ "x-workspace-id": ws });

/** Owner makes a team workspace. */
async function team(c: Ctx) {
  const owner = await signUp(c, "owner@example.com");
  const ws = await call(c, "POST", "/workspaces", { token: owner.token, body: { name: "Acme" } });
  expect(ws.status).toBe(201);
  return { owner, ws: ws.body.id as string };
}

/** Invites `email` with `role` and accepts as that user (signing them up). */
async function join(c: Ctx, ownerToken: string, ws: string, email: string, role: Role) {
  const inv = await call(c, "POST", `/workspaces/${ws}/invites`, { token: ownerToken, body: { email, role } });
  expect(inv.status).toBe(201);
  const token = String(inv.body.url).split("/invite/")[1]!;
  const user = await signUp(c, email);
  expect((await call(c, "POST", `/invites/${token}/accept`, { token: user.token })).status).toBe(200);
  return user;
}

describe("workspaces and invites", () => {
  it("lists the personal workspace first, and the team after creating one", async () => {
    const { owner, ws } = await team(ctx);
    const list = await call(ctx, "GET", "/workspaces", { token: owner.token });
    expect(list.body.items).toMatchObject([
      { id: `ws_${owner.userId}`, personal: true, role: "owner" },
      { id: ws, name: "Acme", personal: false, role: "owner", members: 1 },
    ]);
  });

  it("invites by link: shown once, stored hashed, only for the invited address, once, until it expires", async () => {
    const { owner, ws } = await team(ctx);
    const inv = await call(ctx, "POST", `/workspaces/${ws}/invites`, { token: owner.token, body: { email: "Viewer@Example.com", role: "viewer" } });
    expect(inv.body.url).toMatch(/^http:\/\/localhost:3000\/invite\/[\w-]{20,}$/);
    const token = String(inv.body.url).split("/invite/")[1]!;
    const row = await ctx.db.invite.findFirstOrThrow({ where: { workspaceId: ws } });
    expect(row.tokenHash).not.toBe(token);
    expect(row.email).toBe("viewer@example.com");

    const stranger = await signUp(ctx, "stranger@example.com");
    expect((await call(ctx, "GET", `/invites/${token}`, { token: stranger.token })).body).toMatchObject({ workspace: { id: ws, name: "Acme" }, role: "viewer" });
    expect((await call(ctx, "POST", `/invites/${token}/accept`, { token: stranger.token })).status).toBe(403);

    const viewer = await signUp(ctx, "viewer@example.com");
    expect((await call(ctx, "POST", `/invites/${token}/accept`, { token: viewer.token })).body).toMatchObject({ role: "viewer" });
    expect((await call(ctx, "POST", `/invites/${token}/accept`, { token: viewer.token })).status).toBe(409);
    const members = await call(ctx, "GET", `/workspaces/${ws}/members`, { token: viewer.token });
    expect(members.body.items.map((m: { email: string; role: string }) => [m.email, m.role])).toEqual([
      ["owner@example.com", "owner"],
      ["viewer@example.com", "viewer"],
    ]);

    const late = await call(ctx, "POST", `/workspaces/${ws}/invites`, { token: owner.token, body: { email: "late@example.com", role: "member" } });
    await ctx.db.invite.updateMany({ where: { email: "late@example.com" }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const lateUser = await signUp(ctx, "late@example.com");
    expect((await call(ctx, "POST", `/invites/${String(late.body.url).split("/invite/")[1]}/accept`, { token: lateUser.token })).status).toBe(410);
  });

  it("only owners invite, and a personal workspace can't be shared", async () => {
    const { owner, ws } = await team(ctx);
    const member = await join(ctx, owner.token, ws, "m@example.com", "member");
    expect((await call(ctx, "POST", `/workspaces/${ws}/invites`, { token: member.token, body: { email: "x@example.com", role: "viewer" } })).status).toBe(403);
    const personal = await call(ctx, "POST", `/workspaces/ws_${owner.userId}/invites`, { token: owner.token, body: { email: "x@example.com", role: "viewer" } });
    expect(personal.status).toBe(400);
    expect((await call(ctx, "POST", `/workspaces/${ws}/invites`, { token: owner.token, body: { email: "m@example.com", role: "viewer" } })).status).toBe(409);
  });

  it("keeps an owner: the last one can't step down or leave; members can leave", async () => {
    const { owner, ws } = await team(ctx);
    const member = await join(ctx, owner.token, ws, "m@example.com", "member");
    expect((await call(ctx, "PATCH", `/workspaces/${ws}/members/${owner.userId}`, { token: owner.token, body: { role: "member" } })).status).toBe(409);
    expect((await call(ctx, "DELETE", `/workspaces/${ws}/members/${owner.userId}`, { token: owner.token })).status).toBe(409);
    expect((await call(ctx, "PATCH", `/workspaces/${ws}/members/${owner.userId}`, { token: member.token, body: { role: "viewer" } })).status).toBe(403);
    expect((await call(ctx, "PATCH", `/workspaces/${ws}/members/${member.userId}`, { token: owner.token, body: { role: "owner" } })).status).toBe(200);
    expect((await call(ctx, "PATCH", `/workspaces/${ws}/members/${owner.userId}`, { token: owner.token, body: { role: "member" } })).status).toBe(200);
    const leaver = await join(ctx, member.token, ws, "l@example.com", "viewer");
    expect((await call(ctx, "DELETE", `/workspaces/${ws}/members/${leaver.userId}`, { token: leaver.token })).status).toBe(200);
  });
});

describe("roles on runs", () => {
  it("viewers can read the team's runs but can't start runs or change agents; members can", async () => {
    const { owner, ws } = await team(ctx);
    const viewer = await join(ctx, owner.token, ws, "v@example.com", "viewer");
    const member = await join(ctx, owner.token, ws, "m@example.com", "member");
    await insertRun(ctx, owner.userId, { id: "team-run", workspaceId: ws, status: "COMPLETED" });

    const start = await call(ctx, "POST", "/runs", { token: viewer.token, headers: H(ws), body: { task: "go" } });
    expect(start).toMatchObject({ status: 403, body: { error: expect.stringContaining("member") } });
    expect((await call(ctx, "POST", "/agents", { token: viewer.token, headers: H(ws), body: { name: "a" } })).status).toBe(403);
    expect((await call(ctx, "GET", "/runs", { token: viewer.token, headers: H(ws) })).body.items.map((r: { id: string }) => r.id)).toEqual(["team-run"]);
    expect((await call(ctx, "GET", "/runs/team-run", { token: viewer.token })).body).toMatchObject({ id: "team-run", yourRole: "viewer" });
    expect((await call(ctx, "POST", "/runs/team-run/replay", { token: viewer.token })).status).toBe(403);

    const ok = await call(ctx, "POST", "/runs", { token: member.token, headers: H(ws), body: { task: "go" } });
    expect(ok.status).toBe(202);
    expect(ctx.control.calls.find((c) => c.op === "start")!.args[0]).toMatchObject({ userId: member.userId, workspaceId: ws });
    expect((await call(ctx, "POST", "/agents", { token: member.token, headers: H(ws), body: { name: "shared agent" } })).status).toBe(201);
    expect((await call(ctx, "GET", "/agents", { token: viewer.token, headers: H(ws) })).body.items.map((a: { name: string }) => a.name)).toEqual(["shared agent"]);
  });

  it("only approvers (and owners) can answer approvals, and the answer records who", async () => {
    const { owner, ws } = await team(ctx);
    const member = await join(ctx, owner.token, ws, "m@example.com", "member");
    const viewer = await join(ctx, owner.token, ws, "v@example.com", "viewer");
    const approver = await join(ctx, owner.token, ws, "a@example.com", "approver");
    await insertRun(ctx, member.userId, { id: "r1", workspaceId: ws, status: "WAITING_APPROVAL" });
    await ctx.db.approval.create({ data: { id: "ap1", runId: "r1", stepIndex: 2, tool: "git_push" } });
    ctx.control.state.pending = { approvalId: "ap1", tool: "git_push", input: {}, requestedAtMs: 0, timeoutMs: 1 };
    const decide = (token: string) => call(ctx, "POST", "/runs/r1/approvals/ap1", { token, body: { approved: true } });

    // The member who started the run can't approve its own risky step.
    expect((await decide(member.token)).status).toBe(403);
    expect((await decide(viewer.token)).status).toBe(403);
    expect(ctx.control.calls.filter((c) => c.op === "answerApproval")).toHaveLength(0);
    expect((await decide(approver.token)).status).toBe(202);
    expect(await ctx.db.approval.findUniqueOrThrow({ where: { id: "ap1" } })).toMatchObject({ decidedBy: approver.userId, decidedVia: "web" });
  });

  it("keeps workspaces apart: outsiders get 403 for the workspace and 404 for its runs", async () => {
    const { owner, ws } = await team(ctx);
    const outsider = await signUp(ctx, "out@example.com");
    await insertRun(ctx, owner.userId, { id: "secret-run", workspaceId: ws });
    expect((await call(ctx, "GET", "/runs", { token: outsider.token, headers: H(ws) })).status).toBe(403);
    expect((await call(ctx, "GET", "/runs/secret-run", { token: outsider.token })).status).toBe(404);
    expect((await call(ctx, "GET", "/runs/secret-run/files", { token: outsider.token })).status).toBe(404);
    expect((await call(ctx, "GET", `/workspaces/${ws}/members`, { token: outsider.token })).status).toBe(404);
    // The owner's personal list doesn't mix in the team's runs.
    expect((await call(ctx, "GET", "/runs", { token: owner.token })).body.items).toEqual([]);
  });
});
