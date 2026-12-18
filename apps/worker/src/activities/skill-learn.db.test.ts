// Feature 21 against a real Postgres: a skill saved from a successful run is suggested to a new run of a similar
// task (startRun puts it in the config the workflow writes into the first message) and is readable with read_skill.
import { afterAll, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { WORKER_TEST_DATABASE_URL } = await import("../../test/db-url.js");
  process.env.DATABASE_URL = WORKER_TEST_DATABASE_URL;
  process.env.LLM_PROVIDER = "groq";
  process.env.GROQ_API_KEY ||= "test-key-unused";
  delete (globalThis as { prisma?: unknown }).prisma;
});

const { prisma } = await import("@harness/db");
const { draftSkill } = await import("@harness/shared");
const { startRun } = await import("./run.js");
const { readSkill } = await import("../memory/store.js");
const { firstMessage } = await import("../core/agent-core.js");

const tag = `skl-${Date.now().toString(36)}`;
const userId = `${tag}-user`;

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: userId } }); // skills, runs and the workspace go with the user
  await prisma.$disconnect();
});

describe("learning by demonstration", () => {
  it("a skill saved from a run guides a new run of a similar task, and not an unrelated one", async () => {
    await prisma.user.create({ data: { id: userId, email: `${tag}@example.com`, passwordHash: "x" } });
    // The demonstration: a finished run and the tool steps it took.
    const first = await startRun({ runId: `${tag}-r1`, workflowId: `${tag}-wf1`, req: { source: "api", userId, task: "Fix the failing tests in the python repo github.com/a/b", idempotencyKey: `${tag}-1` } });
    expect(first.suggestedSkills).toBeUndefined();
    const out = (exit: number) => ({ output: `<untrusted_content source="bash">\nexit code: ${exit}\n</untrusted_content>`, isError: false });
    await prisma.step.createMany({
      data: [
        { runId: `${tag}-r1`, index: 0, kind: "tool", name: "bash", input: { input: { command: "git clone https://github.com/a/b repo" } }, output: out(0) },
        { runId: `${tag}-r1`, index: 1, kind: "tool", name: "bash", input: { input: { command: "cd repo && pytest -q" } }, output: out(0) },
      ],
    });
    const run = await prisma.run.update({ where: { id: `${tag}-r1` }, data: { status: "COMPLETED", finalText: "Fixed; all tests pass." } });
    const steps = await prisma.step.findMany({ where: { runId: run.id }, orderBy: { index: "asc" } });
    // What the run page's "Save as skill" saves (via POST /memory/skills), after the user's review.
    const draft = draftSkill(run, steps);
    await prisma.userSkill.create({ data: { userId, ...draft } });

    const similar = await startRun({ runId: `${tag}-r2`, workflowId: `${tag}-wf2`, req: { source: "api", userId, task: "The tests fail in github.com/c/d (python). Fix them.", idempotencyKey: `${tag}-2` } });
    expect(similar.suggestedSkills?.map((s) => s.name)).toEqual([draft.name]);
    // The agent is told about it in its first message and can load the playbook.
    expect(firstMessage("task", undefined, 0, undefined, false, similar.suggestedSkills)).toContain(`- ${draft.name}: Learned from a run`);
    expect(await readSkill(draft.name, userId)).toContain("cd repo && pytest -q");

    const other = await startRun({ runId: `${tag}-r3`, workflowId: `${tag}-wf3`, req: { source: "api", userId, task: "Write a haiku about autumn", idempotencyKey: `${tag}-3` } });
    expect(other.suggestedSkills).toBeUndefined();
    // Every skill is still listed in the system prompt either way.
    expect(other.skills?.map((s) => s.name)).toContain(draft.name);
  });
});
