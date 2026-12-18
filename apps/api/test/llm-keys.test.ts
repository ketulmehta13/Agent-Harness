import { randomBytes } from "node:crypto";
import { decryptSecret, encryptSecret, llmKeyContext } from "@harness/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, insertRun, setupApi, signUp } from "./helpers.js";

const ctx = setupApi({ integrations: { llmProvider: "groq", groq: true, anthropic: false, e2b: false, sandbox: "local", githubWebhook: false } });
const KEY = "gsk_test_secret_value_9876";

beforeEach(() => {
  process.env.SECRETS_MASTER_KEY = randomBytes(32).toString("base64");
});
afterEach(() => {
  delete process.env.SECRETS_MASTER_KEY;
});

describe("encryptSecret / decryptSecret", () => {
  it("round-trips, uses a fresh IV each time, and refuses a wrong context, a tampered value or a missing key", () => {
    const a = encryptSecret("hello", "ctx:1");
    expect(a).not.toContain("hello");
    expect(encryptSecret("hello", "ctx:1")).not.toBe(a);
    expect(decryptSecret(a, "ctx:1")).toBe("hello");
    expect(() => decryptSecret(a, "ctx:2")).toThrow();
    const [v, iv, tag, data] = a.split(":");
    const flipped = Buffer.from(data!, "base64");
    flipped[0] = flipped[0]! ^ 1;
    expect(() => decryptSecret([v, iv, tag, flipped.toString("base64")].join(":"), "ctx:1")).toThrow();
    expect(() => decryptSecret(a, "ctx:1", { SECRETS_MASTER_KEY: randomBytes(32).toString("base64") })).toThrow();
    expect(() => encryptSecret("x", "c", {})).toThrow(/SECRETS_MASTER_KEY/);
  });
});

describe("/me/llm-keys", () => {
  it("saves a key encrypted and only ever returns its last 4 characters", async () => {
    const { token, userId } = await signUp(ctx);
    const put = await call(ctx, "PUT", "/me/llm-keys/groq", { token, body: { key: KEY } });
    expect(put).toMatchObject({ status: 200, body: { key: { provider: "groq", last4: "9876" } } });
    const list = await call(ctx, "GET", "/me/llm-keys", { token });
    expect(list.body).toMatchObject({ available: true, activeProvider: "groq", keys: [{ provider: "groq", last4: "9876" }] });
    // The key appears in no response, and the row holds only ciphertext bound to this user.
    expect(JSON.stringify([put.body, list.body])).not.toContain(KEY);
    const row = await ctx.db.llmKey.findUniqueOrThrow({ where: { userId_provider: { userId, provider: "groq" } } });
    expect(row.ciphertext).not.toContain(KEY);
    expect(decryptSecret(row.ciphertext, llmKeyContext(userId, "groq"))).toBe(KEY);
  });

  it("replaces and removes keys, per user", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    await call(ctx, "PUT", "/me/llm-keys/claude", { token: a.token, body: { key: "sk-ant-first-1111" } });
    await call(ctx, "PUT", "/me/llm-keys/claude", { token: a.token, body: { key: "sk-ant-second-2222" } });
    expect((await call(ctx, "GET", "/me/llm-keys", { token: a.token })).body.keys).toMatchObject([{ provider: "claude", last4: "2222" }]);
    expect((await call(ctx, "GET", "/me/llm-keys", { token: b.token })).body.keys).toEqual([]);
    expect((await call(ctx, "DELETE", "/me/llm-keys/claude", { token: b.token })).status).toBe(404);
    expect((await call(ctx, "DELETE", "/me/llm-keys/claude", { token: a.token })).status).toBe(200);
    expect((await call(ctx, "GET", "/me/llm-keys", { token: a.token })).body.keys).toEqual([]);
  });

  it("rejects unknown providers and malformed keys, and needs SECRETS_MASTER_KEY to save", async () => {
    const { token } = await signUp(ctx);
    expect((await call(ctx, "PUT", "/me/llm-keys/openai", { token, body: { key: KEY } })).status).toBe(400);
    expect((await call(ctx, "PUT", "/me/llm-keys/groq", { token, body: { key: "short" } })).status).toBe(400);
    expect((await call(ctx, "PUT", "/me/llm-keys/groq", { token, body: { key: "Bearer gsk_abc_defgh" } })).status).toBe(400);
    delete process.env.SECRETS_MASTER_KEY;
    const r = await call(ctx, "PUT", "/me/llm-keys/groq", { token, body: { key: KEY } });
    expect(r).toMatchObject({ status: 503, body: { error: expect.stringContaining("SECRETS_MASTER_KEY") } });
    expect((await call(ctx, "GET", "/me/llm-keys", { token })).body.available).toBe(false);
    expect((await call(ctx, "GET", "/me/llm-keys")).status).toBe(401);
  });
});

describe("usage with your own key", () => {
  it("reports byok spend separately and leaves it out of today's budget", async () => {
    const { token, userId } = await signUp(ctx);
    const run = await insertRun(ctx, userId);
    const row = { runId: run.id, userId, kind: "llm", model: "openai/gpt-oss-120b", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
    await ctx.db.costEntry.create({ data: { ...row, key: "k1", costUsd: 2, byok: true } });
    await ctx.db.costEntry.create({ data: { ...row, key: "k2", costUsd: 0.5 } });
    await call(ctx, "PUT", "/usage/budget", { token, body: { dailyBudgetUsd: 1 } });

    const usage = await call(ctx, "GET", "/usage", { token });
    expect(usage.body.today).toMatchObject({ spentTodayUsd: 0.5, dailyBudgetUsd: 1, exceeded: false });
    expect(usage.body.byok).toEqual({ todayUsd: 2, last30DaysUsd: 2, calls30Days: 1 });
    // Runs are not blocked by spend on the user's own key.
    expect((await call(ctx, "POST", "/runs", { token, body: { task: "go" } })).status).toBe(202);
  });
});
