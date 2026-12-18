// Workspace secrets vault (feature 17): write-only values, names for everyone in the workspace, changes by owners.
import { randomBytes } from "node:crypto";
import { decryptSecret, secretContext } from "@harness/db";
import type { Role } from "@harness/shared/workspace";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, setupApi, signUp, type Ctx } from "./helpers.js";

const ctx = setupApi();
const VALUE = "ghp_test_value_0123456789abcdef";
const H = (ws: string) => ({ "x-workspace-id": ws });

beforeEach(() => {
  process.env.SECRETS_MASTER_KEY = randomBytes(32).toString("base64");
});
afterEach(() => {
  delete process.env.SECRETS_MASTER_KEY;
});

async function teamWith(c: Ctx, role: Role) {
  const owner = await signUp(c, "owner@example.com");
  const ws = (await call(c, "POST", "/workspaces", { token: owner.token, body: { name: "Acme" } })).body.id as string;
  const inv = await call(c, "POST", `/workspaces/${ws}/invites`, { token: owner.token, body: { email: "m@example.com", role } });
  const other = await signUp(c, "m@example.com");
  await call(c, "POST", `/invites/${String(inv.body.url).split("/invite/")[1]}/accept`, { token: other.token });
  return { owner, other, ws };
}

describe("/secrets", () => {
  it("stores the value encrypted and bound to the workspace, and never returns it", async () => {
    const { token, userId } = await signUp(ctx);
    const put = await call(ctx, "PUT", "/secrets/GITHUB_TOKEN", { token, body: { value: VALUE } });
    expect(put).toMatchObject({ status: 200, body: { secret: { name: "GITHUB_TOKEN" } } });
    const list = await call(ctx, "GET", "/secrets", { token });
    expect(list.body).toMatchObject({ available: true, secrets: [{ name: "GITHUB_TOKEN" }] });
    expect(Object.keys(list.body.secrets[0]).sort()).toEqual(["createdAt", "name", "updatedAt"]);

    const ws = `ws_${userId}`;
    const row = await ctx.db.secret.findUniqueOrThrow({ where: { workspaceId_name: { workspaceId: ws, name: "GITHUB_TOKEN" } } });
    expect(row.ciphertext).not.toContain(VALUE);
    expect(JSON.stringify([put.body, list.body])).not.toContain(VALUE);
    expect(JSON.stringify([put.body, list.body])).not.toContain(row.ciphertext);
    expect(decryptSecret(row.ciphertext, secretContext(ws, "GITHUB_TOKEN"))).toBe(VALUE);
    // Copied to another workspace (or renamed), the ciphertext doesn't decrypt.
    expect(() => decryptSecret(row.ciphertext, secretContext("ws_other", "GITHUB_TOKEN"))).toThrow();
    expect(() => decryptSecret(row.ciphertext, secretContext(ws, "OTHER"))).toThrow();

    // Replace keeps one row; delete removes it; a second delete is a 404.
    await call(ctx, "PUT", "/secrets/GITHUB_TOKEN", { token, body: { value: "new-value-1234" } });
    expect(await ctx.db.secret.count({ where: { workspaceId: ws } })).toBe(1);
    expect((await call(ctx, "DELETE", "/secrets/GITHUB_TOKEN", { token })).status).toBe(200);
    expect((await call(ctx, "DELETE", "/secrets/GITHUB_TOKEN", { token })).status).toBe(404);
  });

  it("lets members see names but only owners add or delete", async () => {
    const { owner, other, ws } = await teamWith(ctx, "approver");
    expect((await call(ctx, "PUT", "/secrets/API_KEY", { token: owner.token, headers: H(ws), body: { value: VALUE } })).status).toBe(200);
    const seen = await call(ctx, "GET", "/secrets", { token: other.token, headers: H(ws) });
    expect(seen.body.secrets.map((s: { name: string }) => s.name)).toEqual(["API_KEY"]);
    expect(JSON.stringify(seen.body)).not.toContain(VALUE);
    expect((await call(ctx, "PUT", "/secrets/API_KEY", { token: other.token, headers: H(ws), body: { value: "stolen-1234" } })).status).toBe(403);
    expect((await call(ctx, "DELETE", "/secrets/API_KEY", { token: other.token, headers: H(ws) })).status).toBe(403);
    // The owner's personal workspace doesn't see the team's secrets, and outsiders can't read the list.
    expect((await call(ctx, "GET", "/secrets", { token: owner.token })).body.secrets).toEqual([]);
    const outsider = await signUp(ctx, "x@example.com");
    expect((await call(ctx, "GET", "/secrets", { token: outsider.token, headers: H(ws) })).status).toBe(403);
  });

  it("refuses bad names, reserved names and too-short values", async () => {
    const { token } = await signUp(ctx);
    for (const name of ["lower", "1ABC", "HAS-DASH", "PATH", "LD_PRELOAD"]) {
      expect((await call(ctx, "PUT", `/secrets/${name}`, { token, body: { value: VALUE } })).status, name).toBe(400);
    }
    expect((await call(ctx, "PUT", "/secrets/OK_NAME", { token, body: { value: "abc" } })).status).toBe(400);
    expect((await call(ctx, "PUT", "/secrets/OK_NAME", { token, body: {} })).status).toBe(400);
  });

  it("answers 503 without SECRETS_MASTER_KEY, and still lists and deletes", async () => {
    const { token } = await signUp(ctx);
    await call(ctx, "PUT", "/secrets/KEEP_ME", { token, body: { value: VALUE } });
    delete process.env.SECRETS_MASTER_KEY;
    const put = await call(ctx, "PUT", "/secrets/NEW_ONE", { token, body: { value: VALUE } });
    expect(put.status).toBe(503);
    expect(put.body.error).toMatch(/SECRETS_MASTER_KEY/);
    expect((await call(ctx, "GET", "/secrets", { token })).body).toMatchObject({ available: false, secrets: [{ name: "KEEP_ME" }] });
    expect((await call(ctx, "DELETE", "/secrets/KEEP_ME", { token })).status).toBe(200);
  });
});
