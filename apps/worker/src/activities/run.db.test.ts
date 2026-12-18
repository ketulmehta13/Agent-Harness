// Rule 2 against a real Postgres: Temporal retries an activity whenever it can't be sure it finished,
// so every side-effecting activity must be safe to run twice with the same key. Each case below runs
// the activity twice, the way a retry would, and checks the database holds exactly one result.
// Uses its own database (harness_worker_test, migrated by test/global-setup.ts).
import { afterAll, describe, expect, it, vi } from "vitest";

// Must run before @harness/db is imported: its PrismaClient reads DATABASE_URL when it's created.
await vi.hoisted(async () => {
  const { WORKER_TEST_DATABASE_URL } = await import("../../test/db-url.js");
  process.env.DATABASE_URL = WORKER_TEST_DATABASE_URL;
  // startRun asks the LLM setup for the compaction threshold; no request is made.
  process.env.LLM_PROVIDER = "groq";
  process.env.GROQ_API_KEY ||= "test-key-unused";
  // A client cached on globalThis by an earlier test file could point at another database.
  delete (globalThis as { prisma?: unknown }).prisma;
});

const { prisma } = await import("@harness/db");
const { finishRun, saveStep, startRun } = await import("./run.js");
const { requestApproval, resolveApproval } = await import("./approvals.js");

// Unique per test run, so a leftover row from a crashed run can't collide.
const tag = `idem-${Date.now().toString(36)}`;
const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const req = (key: string) => ({ source: "api" as const, userId: `${tag}-user`, task: "t", idempotencyKey: key });

afterAll(async () => {
  // Steps and approvals go with their runs (onDelete: Cascade).
  await prisma.run.deleteMany({ where: { userId: `${tag}-user` } });
  await prisma.$disconnect();
});

describe("side-effecting activities are safe to run twice (rule 2)", () => {
  it("startRun: a retry (even with a new Temporal run id) finds the same Run row", async () => {
    const key = `${tag}-start`;
    await startRun({ runId: `${tag}-r1`, workflowId: "wf-1", req: req(key) });
    await startRun({ runId: `${tag}-r1-retry`, workflowId: "wf-1", req: req(key) });

    const rows = await prisma.run.findMany({ where: { idempotencyKey: key } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(`${tag}-r1`); // the first id wins; the retry doesn't create a second run
  });

  it("saveStep: the same (runId, index) twice is one row holding the latest output", async () => {
    const runId = `${tag}-r2`;
    await startRun({ runId, workflowId: "wf-2", req: req(`${tag}-steps`) });
    await saveStep({ runId, index: 0, kind: "llm", output: { text: "first try" } });
    await saveStep({ runId, index: 0, kind: "llm", output: { text: "retry" } });
    await saveStep({ runId, index: 1, kind: "tool", name: "bash", output: { output: "ok" } });

    const steps = await prisma.step.findMany({ where: { runId }, orderBy: { index: "asc" } });
    expect(steps.map((s) => s.index)).toEqual([0, 1]);
    expect(steps[0]!.output).toEqual({ text: "retry" });
  });

  it("requestApproval / resolveApproval: one Approval row, same id on retry, decision kept", async () => {
    const runId = `${tag}-r3`;
    await startRun({ runId, workflowId: "wf-3", req: req(`${tag}-appr`) });
    const a = await requestApproval({ runId, stepIndex: 4, tool: "git_push", input: { branch: "main" } });
    const b = await requestApproval({ runId, stepIndex: 4, tool: "git_push", input: { branch: "main" } });
    expect(b).toBe(a);

    await resolveApproval({ runId, stepIndex: 4, status: "APPROVED" });
    await resolveApproval({ runId, stepIndex: 4, status: "APPROVED" });
    const rows = await prisma.approval.findMany({ where: { runId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: a, status: "APPROVED" });
    expect((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).status).toBe("RUNNING");
  });

  it("finishRun: running it twice leaves the same final state (totals not added twice)", async () => {
    const runId = `${tag}-r4`;
    await startRun({ runId, workflowId: "wf-4", req: req(`${tag}-finish`) });
    const done = { runId, status: "COMPLETED" as const, finalText: "answer", usage, costUsd: 0.02 };
    await finishRun(done);
    await finishRun(done);

    const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ status: "COMPLETED", finalText: "answer", costUsd: 0.02, usage });
  });
});

describe("template runs", () => {
  const tpl = `${tag}-tpl`;
  afterAll(async () => {
    await prisma.run.deleteMany({ where: { templateId: tpl } });
    await prisma.template.deleteMany({ where: { id: tpl } });
  });

  it("startRun applies the template's agent settings when no agent is picked, and records the template", async () => {
    await prisma.template.create({
      data: {
        id: tpl,
        title: "CSV helper",
        description: "d",
        category: "Data",
        icon: "table",
        prompt: "p",
        fields: [],
        agent: { systemPrompt: "Round to 2 decimals.", tools: ["bash"], maxSteps: 7, allowOut: [] },
      },
    });
    const config = await startRun({ runId: `${tag}-t1`, workflowId: "wf-t", req: { ...req(`${tag}-tpl-run`), templateId: tpl } });
    expect(config).toMatchObject({ maxSteps: 7, instructions: "Round to 2 decimals.", allowOut: [] });
    expect(config.tools).toContain("bash");
    expect(config.tools).not.toContain("write_file");
    expect((await prisma.run.findUniqueOrThrow({ where: { id: `${tag}-t1` } })).templateId).toBe(tpl);
  });

  it("an unknown template fails the run without retrying", async () => {
    const err = await startRun({ runId: `${tag}-t2`, workflowId: "wf-t2", req: { ...req(`${tag}-tpl-missing`), templateId: `${tag}-nope` } }).catch((e: unknown) => e);
    expect(err).toMatchObject({ type: "TemplateNotFound", nonRetryable: true });
  });
});

// Feature 13: a fork copies the source's steps before the fork point and continues from them.
describe("startRun fork", () => {
  const src = `${tag}-src`;
  const calls = (id: string) => [{ id, name: "bash", input: { command: id } }];

  it("copies the earlier steps (cost 0), records the fork, and returns its history and checkpoint", async () => {
    await startRun({ runId: src, workflowId: "wf-src", req: req(`${tag}-src`) });
    await saveStep({ runId: src, index: 0, kind: "llm", name: "m", input: { step: 1 }, output: { text: "a", calls: calls("a") }, costUsd: 0.2 });
    await saveStep({ runId: src, index: 1, kind: "tool", name: "bash", input: { id: "a", input: {} }, output: { output: "A", isError: false } });
    await saveStep({ runId: src, index: 2, kind: "llm", name: "m", input: { step: 2 }, output: { text: null, calls: calls("b") }, costUsd: 0.2 });
    await saveStep({ runId: src, index: 3, kind: "tool", name: "bash", input: { id: "b", input: {} } });
    await prisma.checkpoint.create({ data: { runId: src, stepIndex: 1, snapshotId: "snap-1" } });
    await prisma.checkpoint.create({ data: { runId: src, stepIndex: 3, snapshotId: "snap-3" } });

    const forkReq = { ...req(`${tag}-fork`), fork: { runId: src, beforeIndex: 2 } };
    const config = await startRun({ runId: `${tag}-f1`, workflowId: "wf-f", req: forkReq });
    // A retried startRun doesn't copy the rows twice.
    await startRun({ runId: `${tag}-f1`, workflowId: "wf-f", req: forkReq });

    expect(config.fork).toMatchObject({ fromRunId: src, step: 1, index: 2, snapshot: "snap-1" });
    expect(config.fork!.history).toEqual([
      { role: "assistant", text: "a", toolCalls: calls("a") },
      { role: "tool", results: [{ toolCallId: "a", output: "A", isError: false }] },
    ]);
    const steps = await prisma.step.findMany({ where: { runId: `${tag}-f1` }, orderBy: { index: "asc" } });
    expect(steps.map((s) => [s.index, s.costUsd])).toEqual([[0, 0], [1, 0]]);
    const row = await prisma.run.findUniqueOrThrow({ where: { id: `${tag}-f1` } });
    expect(row).toMatchObject({ forkOfRunId: src, forkAtStep: 2 });
  });

  it("a replay (no fork point) records the source but copies nothing", async () => {
    const config = await startRun({ runId: `${tag}-f2`, workflowId: "wf-f2", req: { ...req(`${tag}-replay`), fork: { runId: src } } });
    expect(config.fork).toBeUndefined();
    expect(await prisma.step.count({ where: { runId: `${tag}-f2` } })).toBe(0);
    expect((await prisma.run.findUniqueOrThrow({ where: { id: `${tag}-f2` } })).forkOfRunId).toBe(src);
  });

  it("refuses to fork another user's run", async () => {
    const other = { ...req(`${tag}-steal`), userId: `${tag}-other`, fork: { runId: src, beforeIndex: 2 } };
    const err = await startRun({ runId: `${tag}-f3`, workflowId: "wf-f3", req: other }).catch((e: unknown) => e);
    expect(err).toMatchObject({ type: "ForkSourceNotFound", nonRetryable: true });
    expect(await prisma.run.count({ where: { id: `${tag}-f3` } })).toBe(0);
  });
});
