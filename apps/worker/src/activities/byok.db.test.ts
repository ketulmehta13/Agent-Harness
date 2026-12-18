// Bring your own key (feature 15) against a real Postgres: a run whose owner saved a key calls the provider
// with that key, and the spend is marked byok and kept out of the daily budget. No real provider is called.
import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { WORKER_TEST_DATABASE_URL } = await import("../../test/db-url.js");
  process.env.DATABASE_URL = WORKER_TEST_DATABASE_URL;
  process.env.LLM_PROVIDER = "groq";
  process.env.GROQ_API_KEY = "server-key-0000";
  delete process.env.LLM_FALLBACK;
  delete process.env.DAILY_BUDGET_USD;
  delete (globalThis as { prisma?: unknown }).prisma;
});
process.env.SECRETS_MASTER_KEY = randomBytes(32).toString("base64");

// Captures the Authorization header of every provider request; answers like Groq would.
const seen: string[] = [];
vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
  seen.push(new Headers(init.headers).get("authorization") ?? "");
  const body = { choices: [{ finish_reason: "stop", message: { content: "ok" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } };
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
});

const { budgetStatus, prisma, saveLlmKey } = await import("@harness/db");
const { llmForRun } = await import("./context.js");
const { recordCost } = await import("./costs.js");
const { startRun } = await import("./run.js");

const tag = `byok-${Date.now().toString(36)}`;
const usage = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 };

async function runFor(name: string, dailyBudgetUsd: number | null = null) {
  const u = await prisma.user.create({ data: { email: `${tag}-${name}@example.com`, passwordHash: "x", dailyBudgetUsd } });
  const runId = `${tag}-${name}`;
  await startRun({ runId, workflowId: "wf", req: { source: "api", userId: u.id, task: "t", idempotencyKey: runId } });
  return { userId: u.id, runId };
}

async function chatAs(runId: string) {
  const llm = await llmForRun(runId);
  await llm.provider.chat({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [], model: llm.model });
  return llm;
}

afterAll(async () => {
  await prisma.costEntry.deleteMany({ where: { key: { startsWith: tag } } });
  await prisma.run.deleteMany({ where: { idempotencyKey: { startsWith: tag } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: tag } } });
  await prisma.$disconnect();
  vi.unstubAllGlobals();
});

describe("bring your own key", () => {
  it("calls the provider with the run owner's key, and with the server's key for everyone else", async () => {
    const mine = await runFor("mine");
    const other = await runFor("other");
    await saveLlmKey(prisma, mine.userId, "groq", "gsk_user_key_1234");

    seen.length = 0;
    const a = await chatAs(mine.runId);
    const b = await chatAs(other.runId);
    expect(seen).toEqual(["Bearer gsk_user_key_1234", "Bearer server-key-0000"]);
    expect([a.byok, b.byok]).toEqual([true, false]);
    expect(a.label).toContain("your key");
    // The key goes nowhere but the request header: not in the setup's label or model.
    expect(JSON.stringify({ label: a.label, model: a.model })).not.toContain("gsk_user_key_1234");
  });

  it("uses a replaced key at once, and the server's key again once it is removed", async () => {
    const r = await runFor("rotate");
    await saveLlmKey(prisma, r.userId, "groq", "gsk_first_aaaa");
    await saveLlmKey(prisma, r.userId, "groq", "gsk_second_bbbb");
    seen.length = 0;
    await chatAs(r.runId);
    await prisma.llmKey.deleteMany({ where: { userId: r.userId } });
    await chatAs(r.runId);
    expect(seen).toEqual(["Bearer gsk_second_bbbb", "Bearer server-key-0000"]);
  });

  it("falls back to the server's key when the saved key can't be decrypted", async () => {
    const r = await runFor("broken");
    await prisma.llmKey.create({ data: { userId: r.userId, provider: "groq", ciphertext: "v1:AAAA:AAAA:AAAA", last4: "xxxx" } });
    seen.length = 0;
    expect((await chatAs(r.runId)).byok).toBe(false);
    expect(seen).toEqual(["Bearer server-key-0000"]);
  });

  it("counts byok spend separately: it never fills the daily budget", async () => {
    const r = await runFor("budget", 0.01);
    await recordCost({ runId: r.runId, kind: "llm", model: "openai/gpt-oss-120b", usage, costUsd: 5, byok: true }, `${tag}:c:1`);
    await recordCost({ runId: r.runId, kind: "llm", model: "openai/gpt-oss-120b", usage, costUsd: 0.004 }, `${tag}:c:2`);

    const rows = await prisma.costEntry.findMany({ where: { runId: r.runId }, orderBy: { key: "asc" }, select: { byok: true, costUsd: true } });
    expect(rows).toEqual([
      { byok: true, costUsd: 5 },
      { byok: false, costUsd: 0.004 },
    ]);
    const status = await budgetStatus(prisma, r.userId);
    expect(status.spentTodayUsd).toBeCloseTo(0.004);
    expect(status.exceeded).toBe(false);
  });
});
