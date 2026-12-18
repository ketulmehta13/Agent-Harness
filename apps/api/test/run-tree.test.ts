// Feature 22: the run tree. A run lists the helpers it started (grouped per delegate_parallel call); a helper
// links back to its parent. Access follows the run's workspace like every other run route.
import { describe, expect, it } from "vitest";
import { call, insertRun, setupApi, signUp } from "./helpers.js";

const ctx = setupApi();

async function tree(userId: string) {
  const parent = await insertRun(ctx, userId, { status: "COMPLETED" });
  const child = async (key: string, status: "COMPLETED" | "FAILED", task: string) => {
    const c = await insertRun(ctx, userId, { status });
    await ctx.db.run.update({ where: { id: c.id }, data: { parentRunId: parent.id, idempotencyKey: `${parent.idempotencyKey}:helper:${key}`, task, costUsd: 0.01 } });
    await ctx.db.step.create({ data: { runId: c.id, index: 0, kind: "llm", output: { text: "x" } } });
    return c.id;
  };
  const ids = [await child("3", "COMPLETED", "research alone"), await child("5.1", "COMPLETED", "part one"), await child("5.2", "FAILED", "part two")];
  return { parent: parent.id, ids };
}

describe("run tree", () => {
  it("lists a run's helpers with their parallel group, and a helper's parent", async () => {
    const a = await signUp(ctx, "a@example.com");
    const { parent, ids } = await tree(a.userId);
    const res = await call(ctx, "GET", `/runs/${parent}/helpers`, { token: a.token });
    expect(res.status).toBe(200);
    expect(res.body.parent).toBeNull();
    expect(res.body.items).toMatchObject([
      { id: ids[0], task: "research alone", status: "COMPLETED", group: null, steps: 1, costUsd: 0.01 },
      { id: ids[1], task: "part one", group: "5" },
      { id: ids[2], task: "part two", status: "FAILED", group: "5" },
    ]);
    // Idempotency keys stay server-side.
    expect(JSON.stringify(res.body)).not.toContain("helper:5.1");

    const up = await call(ctx, "GET", `/runs/${ids[1]}/helpers`, { token: a.token });
    expect(up.body).toMatchObject({ parent: { id: parent, status: "COMPLETED" }, items: [] });
  });

  it("is private to the run's workspace", async () => {
    const a = await signUp(ctx, "a@example.com");
    const { parent } = await tree(a.userId);
    const b = await signUp(ctx, "b@example.com");
    expect((await call(ctx, "GET", `/runs/${parent}/helpers`, { token: b.token })).status).toBe(404);
    expect((await call(ctx, "GET", `/runs/${parent}/helpers`)).status).toBe(401);
  });
});
