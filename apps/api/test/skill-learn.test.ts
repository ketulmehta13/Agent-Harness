// Feature 21: a successful run becomes a skill draft; saved skills are suggested for matching tasks.
import { describe, expect, it } from "vitest";
import { call, insertRun, setupApi, signUp } from "./helpers.js";

const ctx = setupApi();

async function finishedRun(userId: string, status: "COMPLETED" | "FAILED" | "RUNNING" = "COMPLETED") {
  const run = await insertRun(ctx, userId, { status });
  await ctx.db.run.update({ where: { id: run.id }, data: { task: "Fix the failing tests in the python repo github.com/a/b", finalText: status === "COMPLETED" ? "All tests pass." : null } });
  const out = (exit: number) => ({ output: `<untrusted_content source="bash">\nexit code: ${exit}\n</untrusted_content>`, isError: false });
  await ctx.db.step.createMany({
    data: [
      { runId: run.id, index: 0, kind: "llm", output: { text: "plan" } },
      { runId: run.id, index: 1, kind: "tool", name: "bash", input: { input: { command: "git clone https://github.com/a/b repo" } }, output: out(0) },
      { runId: run.id, index: 2, kind: "tool", name: "bash", input: { input: { command: "cd repo && pytest -q" } }, output: out(0) },
    ],
  });
  return run.id;
}

describe("learning by demonstration", () => {
  it("drafts a skill from a finished run; once saved, it is suggested for a similar task", async () => {
    const a = await signUp(ctx, "a@example.com");
    const id = await finishedRun(a.userId);
    const draft = await call(ctx, "GET", `/runs/${id}/skill-draft`, { token: a.token });
    expect(draft.status).toBe(200);
    expect(draft.body).toMatchObject({ name: expect.stringMatching(/^[a-z0-9][a-z0-9_-]*$/), nameTaken: false });
    expect(draft.body.body).toContain("# Goal\nFix the failing tests");
    expect(draft.body.body).toContain("2. Run `cd repo && pytest -q`");
    expect(draft.body.body).toContain("## Checks");

    const saved = await call(ctx, "POST", "/memory/skills", { token: a.token, body: { name: draft.body.name, description: draft.body.description, body: draft.body.body } });
    expect(saved.status).toBe(201);
    expect((await call(ctx, "GET", `/runs/${id}/skill-draft`, { token: a.token })).body.nameTaken).toBe(true);

    const task = encodeURIComponent("Tests fail in github.com/c/d, a python project: fix them");
    expect((await call(ctx, "GET", `/memory/skills/suggest?task=${task}`, { token: a.token })).body.items).toEqual([{ name: draft.body.name, description: draft.body.description }]);
    expect((await call(ctx, "GET", `/memory/skills/suggest?task=${encodeURIComponent("bake bread")}`, { token: a.token })).body.items).toEqual([]);
    // Skills are per user: another account gets no suggestion from a's skill.
    const b = await signUp(ctx, "b@example.com");
    expect((await call(ctx, "GET", `/memory/skills/suggest?task=${task}`, { token: b.token })).body.items).toEqual([]);
  });

  it("refuses runs that didn't succeed, and other people's runs", async () => {
    const a = await signUp(ctx, "a@example.com");
    expect((await call(ctx, "GET", `/runs/${await finishedRun(a.userId, "FAILED")}/skill-draft`, { token: a.token })).status).toBe(409);
    expect((await call(ctx, "GET", `/runs/${await finishedRun(a.userId, "RUNNING")}/skill-draft`, { token: a.token })).status).toBe(409);
    const b = await signUp(ctx, "b@example.com");
    expect((await call(ctx, "GET", `/runs/${await finishedRun(a.userId)}/skill-draft`, { token: b.token })).status).toBe(404);
    expect((await call(ctx, "GET", "/runs/nope/skill-draft", { token: a.token })).status).toBe(404);
  });
});
