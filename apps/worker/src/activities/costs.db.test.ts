// Cost ledger and daily budget against a real Postgres (harness_worker_test, migrated by test/global-setup.ts).
import { afterAll, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { WORKER_TEST_DATABASE_URL } = await import("../../test/db-url.js");
  process.env.DATABASE_URL = WORKER_TEST_DATABASE_URL;
  process.env.LLM_PROVIDER = "groq";
  process.env.GROQ_API_KEY ||= "test-key-unused";
  delete process.env.DAILY_BUDGET_USD;
  delete (globalThis as { prisma?: unknown }).prisma;
});

const { budgetStatus, prisma, startOfUtcDay } = await import("@harness/db");
const { recordCost } = await import("./costs.js");
const { saveStep, startRun } = await import("./run.js");

const tag = `cost-${Date.now().toString(36)}`;
const usage = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 };
const req = (userId: string, key: string) => ({ source: "api" as const, userId, task: "t", idempotencyKey: `${tag}-${key}` });

async function user(name: string, dailyBudgetUsd: number | null) {
  return prisma.user.create({ data: { email: `${tag}-${name}@example.com`, passwordHash: "x", dailyBudgetUsd } });
}

afterAll(async () => {
  await prisma.costEntry.deleteMany({ where: { key: { startsWith: tag } } });
  await prisma.run.deleteMany({ where: { idempotencyKey: { startsWith: tag } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: tag } } });
  await prisma.$disconnect();
});

describe("cost ledger", () => {
  it("records each paid call once, under the run's user, even when the activity is retried", async () => {
    const u = await user("ledger", null);
    const runId = `${tag}-r1`;
    await startRun({ runId, workflowId: "wf", req: req(u.id, "ledger") });
    const call = { runId, kind: "llm" as const, model: "ollama/llama3.2", usage, costUsd: 0 };
    await recordCost({ ...call, model: "claude-sonnet-5-5", costUsd: 0.0007 }, `${tag}:a:1`);
    await recordCost({ ...call, model: "claude-sonnet-5-5", costUsd: 0.0007 }, `${tag}:a:1`); // retry of the same activity
    await recordCost(call, `${tag}:a:2`); // a fallback call, answered by the local model

    const rows = await prisma.costEntry.findMany({ where: { runId }, orderBy: { key: "asc" } });
    expect(rows.map((r) => [r.model, r.costUsd, r.userId])).toEqual([
      ["claude-sonnet-5-5", 0.0007, u.id],
      ["ollama/llama3.2", 0, u.id],
    ]);
  });

  it("records nothing outside an activity (no idempotency key) or without a run", async () => {
    await recordCost({ runId: `${tag}-none`, kind: "llm", model: "m", usage, costUsd: 1 });
    await recordCost({ runId: undefined, kind: "llm", model: "m", usage, costUsd: 1 }, `${tag}:b:1`);
    expect(await prisma.costEntry.count({ where: { OR: [{ runId: `${tag}-none` }, { key: `${tag}:b:1` }] } })).toBe(0);
  });

  it("saveStep stores the step's cost and the run's live total", async () => {
    const u = await user("steps", null);
    const runId = `${tag}-r2`;
    await startRun({ runId, workflowId: "wf", req: req(u.id, "steps") });
    await saveStep({ runId, index: 0, kind: "llm", name: "claude-sonnet-5-5", costUsd: 0.25, runCostUsd: 0.25 });
    await saveStep({ runId, index: 1, kind: "tool", name: "bash" });
    await saveStep({ runId, index: 2, kind: "llm", name: "claude-sonnet-5-5", costUsd: 0.5, runCostUsd: 0.75 });

    const steps = await prisma.step.findMany({ where: { runId }, orderBy: { index: "asc" } });
    expect(steps.map((s) => s.costUsd)).toEqual([0.25, 0, 0.5]);
    expect((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).costUsd).toBe(0.75);
  });
});

describe("daily budget", () => {
  it("counts today's ledger only (UTC), and blocks at the cap", async () => {
    const u = await user("cap", 1);
    const runId = `${tag}-r3`;
    await startRun({ runId, workflowId: "wf", req: req(u.id, "cap-first") });
    const yesterday = new Date(startOfUtcDay(new Date()).getTime() - 60_000);
    const entry = { runId, userId: u.id, kind: "llm", model: "m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
    await prisma.costEntry.create({ data: { ...entry, key: `${tag}:c:old`, costUsd: 50, createdAt: yesterday } });
    await prisma.costEntry.create({ data: { ...entry, key: `${tag}:c:1`, costUsd: 0.6 } });

    const under = await budgetStatus(prisma, u.id);
    expect(under).toMatchObject({ spentTodayUsd: 0.6, dailyBudgetUsd: 1, exceeded: false });

    await prisma.costEntry.create({ data: { ...entry, key: `${tag}:c:2`, costUsd: 0.4 } });
    expect((await budgetStatus(prisma, u.id)).exceeded).toBe(true);
  });

  it("startRun refuses a new run over budget with a clear reason, but the row is kept for /runs", async () => {
    const u = await user("blocked", 0); // a $0 budget blocks every run
    const runId = `${tag}-r4`;
    await expect(startRun({ runId, workflowId: "wf", req: req(u.id, "blocked") })).rejects.toMatchObject({
      type: "BudgetExceeded",
      nonRetryable: true,
      message: expect.stringMatching(/^Daily budget reached: \$0\.0000 spent of \$0\.00 today\. New runs are blocked until 00:00 UTC/),
    });
    expect(await prisma.run.count({ where: { id: runId } })).toBe(1);
  });

  it("helper runs are not gated (they spend from their parent's run)", async () => {
    const u = await user("helper", 0);
    await expect(
      startRun({ runId: `${tag}-r5`, workflowId: "wf", req: req(u.id, "helper"), parentRunId: `${tag}-parent` }),
    ).resolves.toBeTruthy();
  });

  it("no user budget falls back to DAILY_BUDGET_USD; neither set means no cap", async () => {
    const u = await user("env", null);
    expect(await budgetStatus(prisma, u.id, new Date(), {})).toMatchObject({ dailyBudgetUsd: null, exceeded: false });
    expect(await budgetStatus(prisma, u.id, new Date(), { DAILY_BUDGET_USD: "0" })).toMatchObject({ dailyBudgetUsd: 0, exceeded: true });
    await expect(budgetStatus(prisma, u.id, new Date(), { DAILY_BUDGET_USD: "lots" })).rejects.toThrow(/DAILY_BUDGET_USD/);
  });
});
