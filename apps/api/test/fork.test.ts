import { describe, expect, it } from "vitest";
import type { RunRequest } from "@harness/shared";
import { call, insertRun, setupApi, signUp } from "./helpers.js";

const ctx = setupApi();

/** Agent calls at rows 0 and 3, a memory pass at row 2 (not a step), tools at 1 and 4. */
async function withSteps(runId: string) {
  const rows = [
    { index: 0, kind: "llm" as const, name: "m" },
    { index: 1, kind: "tool" as const, name: "bash" },
    { index: 2, kind: "llm" as const, name: "memory_pass:m" },
    { index: 3, kind: "llm" as const, name: "m" },
    { index: 4, kind: "tool" as const, name: "bash" },
  ];
  await ctx.db.step.createMany({ data: rows.map((r) => ({ runId, ...r })) });
}
const started = () => ctx.control.calls.filter((c) => c.op === "start").map((c) => c.args[0] as RunRequest);

describe("POST /runs/:id/fork", () => {
  it("starts a run that keeps the steps before the chosen one, with an edited task", async () => {
    const { token, userId } = await signUp(ctx);
    const run = await insertRun(ctx, userId, { status: "COMPLETED" });
    await ctx.db.run.update({ where: { id: run.id }, data: { desktop: true } });
    await withSteps(run.id);

    const res = await call(ctx, "POST", `/runs/${run.id}/fork`, { token, body: { fromStep: 2, task: "try another way" } });
    expect(res.status).toBe(202);
    // Step 2 is row 3: the memory pass at row 2 isn't an agent step.
    expect(started()[0]).toMatchObject({ task: "try another way", desktop: true, fork: { runId: run.id, beforeIndex: 3 } });

    await call(ctx, "POST", `/runs/${run.id}/fork`, { token, body: { fromStep: 1 } });
    expect(started()[1]).toMatchObject({ task: "t", fork: { runId: run.id, beforeIndex: 0 } });
  });

  it("refuses a step past the end, threads, and other users' runs", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    const run = await insertRun(ctx, a.userId);
    await withSteps(run.id);
    expect(await call(ctx, "POST", `/runs/${run.id}/fork`, { token: a.token, body: { fromStep: 3 } })).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining("has 2 step(s)") },
    });
    expect((await call(ctx, "POST", `/runs/${run.id}/fork`, { token: a.token, body: { fromStep: 0 } })).status).toBe(400);
    expect((await call(ctx, "POST", `/runs/${run.id}/fork`, { token: b.token, body: { fromStep: 1 } })).status).toBe(404);

    await ctx.db.run.update({ where: { id: run.id }, data: { threadId: "chat-1" } });
    expect((await call(ctx, "POST", `/runs/${run.id}/fork`, { token: a.token, body: { fromStep: 1 } })).status).toBe(400);
    expect(started()).toEqual([]);
  });

  it("is idempotent with a key", async () => {
    const { token, userId } = await signUp(ctx);
    const run = await insertRun(ctx, userId);
    await withSteps(run.id);
    const first = await call(ctx, "POST", `/runs/${run.id}/fork`, { token, body: { fromStep: 1, idempotencyKey: "fork-1" } });
    expect(first.status).toBe(202);
    // The worker would have created the row; simulate it so the retry finds it.
    await insertRun(ctx, userId, { id: "forked" });
    await ctx.db.run.update({ where: { id: "forked" }, data: { idempotencyKey: `${userId}:fork-1` } });
    const again = await call(ctx, "POST", `/runs/${run.id}/fork`, { token, body: { fromStep: 1, idempotencyKey: "fork-1" } });
    expect(again).toMatchObject({ status: 200, body: { runId: "forked", duplicate: true } });
    expect(started()).toHaveLength(1);
  });
});

describe("POST /runs/:id/replay", () => {
  it("re-runs a failed run from the start, and refuses runs that didn't fail", async () => {
    const { token, userId } = await signUp(ctx);
    const failed = await insertRun(ctx, userId, { status: "FAILED" });
    const res = await call(ctx, "POST", `/runs/${failed.id}/replay`, { token });
    expect(res.status).toBe(202);
    expect(started()[0]).toMatchObject({ task: "t", fork: { runId: failed.id } });
    expect(started()[0]!.fork!.beforeIndex).toBeUndefined();

    const done = await insertRun(ctx, userId, { status: "COMPLETED" });
    expect((await call(ctx, "POST", `/runs/${done.id}/replay`, { token })).status).toBe(409);
  });
});

describe("GET /runs/:id", () => {
  it("lists the run's checkpoints and the run it was forked from", async () => {
    const { token, userId } = await signUp(ctx);
    const src = await insertRun(ctx, userId);
    const run = await insertRun(ctx, userId);
    await ctx.db.run.update({ where: { id: run.id }, data: { forkOfRunId: src.id, forkAtStep: 2 } });
    await ctx.db.checkpoint.create({ data: { runId: run.id, stepIndex: 4, snapshotId: "harness-snapshot:x" } });
    const res = await call(ctx, "GET", `/runs/${run.id}`, { token });
    expect(res.body).toMatchObject({ forkOfRunId: src.id, forkAtStep: 2, checkpoints: [{ stepIndex: 4 }] });
    // The snapshot id is a server detail (an image tag): not sent to the browser.
    expect(JSON.stringify(res.body)).not.toContain("harness-snapshot");
  });
});
