import { describe, expect, it } from "vitest";
import { call, insertRun, setupApi, signUp, type Ctx } from "./helpers.js";

const ctx = setupApi();

let seq = 0;
async function spend(c: Ctx, userId: string, costUsd: number, over: { model?: string; agentId?: string | null; createdAt?: Date } = {}) {
  await c.db.costEntry.create({
    data: {
      key: `k-${++seq}`,
      runId: "r",
      userId,
      agentId: over.agentId ?? null,
      kind: "llm",
      model: over.model ?? "claude-sonnet-5-5",
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd,
      ...(over.createdAt ? { createdAt: over.createdAt } : {}),
    },
  });
}

describe("daily budget on POST /runs", () => {
  it("402 with a clear reason once today's spend reaches the budget; nothing is started", async () => {
    const { token, userId } = await signUp(ctx);
    await call(ctx, "PUT", "/usage/budget", { token, body: { dailyBudgetUsd: 0.5 } });
    await spend(ctx, userId, 0.3);
    expect((await call(ctx, "POST", "/runs", { token, body: { task: "under" } })).status).toBe(202);

    await spend(ctx, userId, 0.2);
    const r = await call(ctx, "POST", "/runs", { token, body: { task: "over" } });
    expect(r.status).toBe(402);
    expect(r.body.error).toMatch(/^Daily budget reached: \$0\.5000 spent of \$0\.50 today\. New runs are blocked until 00:00 UTC/);
    expect(ctx.control.calls.filter((c) => c.op === "start")).toHaveLength(1);
  });

  it("yesterday's spend and other users' spend don't count; clearing the budget unblocks", async () => {
    const { token, userId } = await signUp(ctx);
    const other = await signUp(ctx, "b@example.com");
    await call(ctx, "PUT", "/usage/budget", { token, body: { dailyBudgetUsd: 1 } });
    await spend(ctx, userId, 5, { createdAt: new Date(Date.now() - 2 * 86_400_000) });
    await spend(ctx, other.userId, 5);
    expect((await call(ctx, "POST", "/runs", { token, body: { task: "ok" } })).status).toBe(202);

    await call(ctx, "PUT", "/usage/budget", { token, body: { dailyBudgetUsd: 0 } });
    expect((await call(ctx, "POST", "/runs", { token, body: { task: "zero budget" } })).status).toBe(402);
    await call(ctx, "PUT", "/usage/budget", { token, body: { dailyBudgetUsd: null } });
    expect((await call(ctx, "POST", "/runs", { token, body: { task: "no cap" } })).status).toBe(202);
  });

  it("validates the budget value", async () => {
    const { token } = await signUp(ctx);
    expect((await call(ctx, "PUT", "/usage/budget", { token, body: { dailyBudgetUsd: -1 } })).status).toBe(400);
    expect((await call(ctx, "PUT", "/usage/budget", { token, body: { dailyBudgetUsd: "5" } })).status).toBe(400);
    expect((await call(ctx, "PUT", "/usage/budget", { body: { dailyBudgetUsd: 5 } })).status).toBe(401);
  });
});

describe("GET /usage", () => {
  it("today vs budget, 14 zero-filled days, and spend per agent and per model (mine only)", async () => {
    const { token, userId } = await signUp(ctx);
    const other = await signUp(ctx, "b@example.com");
    const agent = await call(ctx, "POST", "/agents", { token, body: { name: "Reporter" } });
    await call(ctx, "PUT", "/usage/budget", { token, body: { dailyBudgetUsd: 2 } });
    await spend(ctx, userId, 0.25, { agentId: agent.body.id });
    await spend(ctx, userId, 0.5, { agentId: agent.body.id, model: "claude-opus-5-5" });
    await spend(ctx, userId, 0, { model: "ollama/llama3.2" }); // a router fallback answer: free, still counted as a call
    await spend(ctx, userId, 1, { createdAt: new Date(Date.now() - 3 * 86_400_000) });
    await spend(ctx, other.userId, 9);

    const r = await call(ctx, "GET", "/usage", { token });
    expect(r.status).toBe(200);
    expect(r.body.today).toMatchObject({ spentTodayUsd: 0.75, dailyBudgetUsd: 2, exceeded: false });
    expect(r.body.days).toHaveLength(14);
    expect(r.body.days.at(-1)).toMatchObject({ day: new Date().toISOString().slice(0, 10), costUsd: 0.75, calls: 3 });
    expect(r.body.days.reduce((s: number, d: { costUsd: number }) => s + d.costUsd, 0)).toBeCloseTo(1.75);
    expect(r.body.agents).toEqual([
      { agentId: null, name: "No agent", costUsd: 1, calls: 2 },
      { agentId: agent.body.id, name: "Reporter", costUsd: 0.75, calls: 2 },
    ]);
    expect(r.body.models.map((m: { model: string; calls: number }) => [m.model, m.calls])).toEqual([
      ["claude-sonnet-5-5", 2],
      ["claude-opus-5-5", 1],
      ["ollama/llama3.2", 1],
    ]);
  });

  it("the run list and run page carry each run's cost, and steps carry theirs", async () => {
    const { token, userId } = await signUp(ctx);
    const { id } = await insertRun(ctx, userId);
    await ctx.db.run.update({ where: { id }, data: { costUsd: 0.42 } });
    await ctx.db.step.create({ data: { runId: id, index: 0, kind: "llm", name: "claude-sonnet-5-5", costUsd: 0.42 } });

    expect((await call(ctx, "GET", "/runs", { token })).body.items[0].costUsd).toBe(0.42);
    const page = await call(ctx, "GET", `/runs/${id}`, { token });
    expect(page.body).toMatchObject({ costUsd: 0.42, steps: [{ costUsd: 0.42 }] });
  });
});
