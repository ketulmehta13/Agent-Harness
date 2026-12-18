// Marketplace (feature 20): publish, browse, copy, rate. Done = another account copies and runs a published template.
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { call, setupApi, signUp, type Ctx } from "./helpers.js";

const ctx = setupApi();
const H = (ws: string) => ({ "x-workspace-id": ws });

async function template(c: Ctx, token: string, over: Record<string, unknown> = {}) {
  const res = await call(c, "POST", "/templates", {
    token,
    body: { title: "Summarize a repo", description: "Reads a repo and sums it up", prompt: "Clone {{repo_url}} and summarize it.", ...over },
  });
  expect(res.status).toBe(201);
  return res.body as { id: string; fields: { name: string }[] };
}
const publish = (c: Ctx, token: string, body: Record<string, unknown>, ws?: string) =>
  call(c, "POST", "/marketplace", { token, body: { description: "Useful", ...body }, ...(ws ? { headers: H(ws) } : {}) });

describe("marketplace", () => {
  it("another account finds, copies and runs a published template", async () => {
    const a = await signUp(ctx, "a@example.com");
    const t = await template(ctx, a.token);
    expect(t.fields.map((f) => f.name)).toEqual(["repo_url"]);
    const pub = await publish(ctx, a.token, { kind: "template", sourceId: t.id, version: "1.0.0" });
    expect(pub).toMatchObject({ status: 201, body: { name: "Summarize a repo", latestVersion: "1.0.0", mine: true } });

    const b = await signUp(ctx, "b@example.com");
    const found = await call(ctx, "GET", "/marketplace?q=summarize&kind=template", { token: b.token });
    expect(found.body.items).toMatchObject([{ id: pub.body.id, mine: false, copies: 0 }]);
    // The publisher's email isn't part of a public listing.
    expect(JSON.stringify(found.body)).not.toContain("a@example.com");

    const copy = await call(ctx, "POST", `/marketplace/${pub.body.id}/copy`, { token: b.token, body: {} });
    expect(copy).toMatchObject({ status: 201, body: { kind: "template", version: "1.0.0" } });
    const own = await call(ctx, "GET", "/templates", { token: b.token });
    expect(own.body.items.map((x: { id: string }) => x.id)).toContain(copy.body.id);

    const run = await call(ctx, "POST", "/runs", { token: b.token, body: { template: { id: copy.body.id, values: { repo_url: "https://github.com/x/y" } } } });
    expect(run.status).toBe(202);
    const started = ctx.control.calls.find((x) => x.op === "start")!.args[0] as { task: string; userId: string };
    expect(started).toMatchObject({ userId: b.userId, task: "Clone https://github.com/x/y and summarize it." });
    expect((await call(ctx, "GET", `/marketplace/${pub.body.id}`, { token: a.token })).body.copies).toBe(1);
  });

  it("publishes only the allow-listed config: no git identity, owner or workspace", async () => {
    const a = await signUp(ctx, "a@example.com");
    const agent = await call(ctx, "POST", "/agents", {
      token: a.token,
      body: { name: "Reviewer", systemPrompt: "Review carefully.", tools: ["bash"], gitName: "Ada Private", gitEmail: "ada@private.example" },
    });
    const pub = await publish(ctx, a.token, { kind: "agent", sourceId: agent.body.id, version: "0.1.0" });
    expect(pub.status).toBe(201);
    const detail = await call(ctx, "GET", `/marketplace/${pub.body.id}`, { token: a.token });
    expect(Object.keys(detail.body.snapshot).sort()).toEqual(["allowOut", "maxSteps", "model", "name", "systemPrompt", "tools"]);
    const text = JSON.stringify(detail.body);
    for (const leak of ["ada@private.example", "Ada Private", a.userId, `ws_${a.userId}`]) expect(text).not.toContain(leak);
  });

  it("refuses to publish secret values or anything that looks like a credential", async () => {
    process.env.SECRETS_MASTER_KEY = randomBytes(32).toString("base64");
    try {
      const a = await signUp(ctx, "a@example.com");
      await call(ctx, "PUT", "/secrets/INTERNAL_TOKEN", { token: a.token, body: { value: "plain-internal-9f8e7d" } });
      const leaky = await template(ctx, a.token, { prompt: "Call the API with plain-internal-9f8e7d for {{thing}}" });
      const r1 = await publish(ctx, a.token, { kind: "template", sourceId: leaky.id, version: "1.0.0" });
      expect(r1.status).toBe(400);
      expect(r1.body.error).toMatch(/INTERNAL_TOKEN/);
      expect(r1.body.error).not.toContain("plain-internal-9f8e7d");

      const keyed = await template(ctx, a.token, { prompt: "Use ghp_abcdefghijklmnopqrstuvwxyz0123456789 on {{repo}}" });
      const r2 = await publish(ctx, a.token, { kind: "template", sourceId: keyed.id, version: "1.0.0" });
      expect(r2.status).toBe(400);
      expect(r2.body.error).toMatch(/GitHub token/);
      // The description is checked too.
      const clean = await template(ctx, a.token);
      expect((await publish(ctx, a.token, { kind: "template", sourceId: clean.id, version: "1.0.0", description: "key sk-ant-abcdefghijklmnopqrstuvwx" })).status).toBe(400);
      expect(await ctx.db.listing.count()).toBe(0);
    } finally {
      delete process.env.SECRETS_MASTER_KEY;
    }
  });

  it("versions only go up; copies can pick an older one", async () => {
    const a = await signUp(ctx, "a@example.com");
    const t = await template(ctx, a.token);
    const first = await publish(ctx, a.token, { kind: "template", sourceId: t.id, version: "1.2.0" });
    expect((await publish(ctx, a.token, { kind: "template", sourceId: t.id, version: "1.2.0" })).status).toBe(409);
    expect((await publish(ctx, a.token, { kind: "template", sourceId: t.id, version: "1.1.9" })).status).toBe(409);
    expect((await publish(ctx, a.token, { kind: "template", sourceId: t.id, version: "v2" })).status).toBe(400);
    const second = await publish(ctx, a.token, { kind: "template", sourceId: t.id, version: "1.10.0", notes: "faster" });
    expect(second).toMatchObject({ status: 200, body: { id: first.body.id, latestVersion: "1.10.0" } });
    const detail = await call(ctx, "GET", `/marketplace/${first.body.id}`, { token: a.token });
    expect(detail.body.versions.map((v: { version: string }) => v.version)).toEqual(["1.10.0", "1.2.0"]);

    const b = await signUp(ctx, "b@example.com");
    expect((await call(ctx, "POST", `/marketplace/${first.body.id}/copy`, { token: b.token, body: { version: "1.2.0" } })).body.version).toBe("1.2.0");
    expect((await call(ctx, "POST", `/marketplace/${first.body.id}/copy`, { token: b.token, body: { version: "9.9.9" } })).status).toBe(404);
  });

  it("checks roles: owners publish, members copy, viewers neither; built-ins and others' items aren't publishable", async () => {
    const owner = await signUp(ctx, "owner@example.com");
    const ws = (await call(ctx, "POST", "/workspaces", { token: owner.token, body: { name: "Team" } })).body.id as string;
    const invite = async (email: string, role: string) => {
      const inv = await call(ctx, "POST", `/workspaces/${ws}/invites`, { token: owner.token, body: { email, role } });
      const u = await signUp(ctx, email);
      await call(ctx, "POST", `/invites/${String(inv.body.url).split("/invite/")[1]}/accept`, { token: u.token });
      return u;
    };
    const member = await invite("member@example.com", "member");
    const viewer = await invite("viewer@example.com", "viewer");
    const t = (await call(ctx, "POST", "/templates", { token: member.token, headers: H(ws), body: { title: "Team task", prompt: "Do {{x}}" } })).body;
    expect((await publish(ctx, member.token, { kind: "template", sourceId: t.id, version: "1.0.0" }, ws)).status).toBe(403);
    const pub = await publish(ctx, owner.token, { kind: "template", sourceId: t.id, version: "1.0.0" }, ws);
    expect(pub.status).toBe(201);
    expect((await call(ctx, "POST", `/marketplace/${pub.body.id}/copy`, { token: viewer.token, headers: H(ws), body: {} })).status).toBe(403);
    expect((await call(ctx, "POST", `/marketplace/${pub.body.id}/copy`, { token: member.token, headers: H(ws), body: {} })).status).toBe(201);

    // A built-in template, and the team's template from someone's personal workspace: not found there.
    expect((await publish(ctx, owner.token, { kind: "template", sourceId: "fix-failing-tests", version: "1.0.0" })).status).toBe(404);
    expect((await publish(ctx, owner.token, { kind: "template", sourceId: t.id, version: "2.0.0" })).status).toBe(404);
    expect((await call(ctx, "DELETE", `/templates/fix-failing-tests`, { token: owner.token })).status).toBe(404);
  });

  it("ratings: 1 to 5, one per account, not your own, averaged", async () => {
    const a = await signUp(ctx, "a@example.com");
    const pub = await publish(ctx, a.token, { kind: "template", sourceId: (await template(ctx, a.token)).id, version: "1.0.0" });
    const rate = (token: string, stars: unknown) => call(ctx, "PUT", `/marketplace/${pub.body.id}/rating`, { token, body: { stars } });
    expect((await rate(a.token, 5)).status).toBe(403);
    const b = await signUp(ctx, "b@example.com");
    const c = await signUp(ctx, "c@example.com");
    expect((await rate(b.token, 6)).status).toBe(400);
    expect((await rate(b.token, 0)).status).toBe(400);
    await rate(b.token, 2);
    await rate(b.token, 4); // changes b's rating, doesn't add one
    expect((await rate(c.token, 5)).body).toMatchObject({ rating: 4.5, ratingCount: 2, myRating: 5 });
    expect((await call(ctx, "GET", `/marketplace/${pub.body.id}`, { token: b.token })).body).toMatchObject({ rating: 4.5, myRating: 4 });
  });

  it("unpublishing hides a listing from others and stops copies; only the publisher can", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    const pub = await publish(ctx, a.token, { kind: "template", sourceId: (await template(ctx, a.token)).id, version: "1.0.0" });
    expect((await call(ctx, "DELETE", `/marketplace/${pub.body.id}`, { token: b.token })).status).toBe(404);
    expect((await call(ctx, "DELETE", `/marketplace/${pub.body.id}`, { token: a.token })).status).toBe(200);
    expect((await call(ctx, "GET", "/marketplace", { token: b.token })).body.items).toEqual([]);
    expect((await call(ctx, "GET", `/marketplace/${pub.body.id}`, { token: b.token })).status).toBe(404);
    expect((await call(ctx, "POST", `/marketplace/${pub.body.id}/copy`, { token: b.token, body: {} })).status).toBe(404);
    expect((await call(ctx, "GET", "/marketplace?mine=true", { token: a.token })).body.items).toMatchObject([{ id: pub.body.id, unlisted: true }]);
  });
});
