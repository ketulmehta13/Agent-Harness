// pnpm evals [name ...]: runs every eval (or the named ones) as real durable runs and prints the pass rate.
// Starts its own worker on an "evals" task queue, so a `pnpm worker` running alongside never takes these.
// Needs: temporal server start-dev, docker compose up -d (Postgres + Redis), Docker for the sandbox,
// and an LLM key in .env. Exit code 1 if any eval fails (CI-friendly).
import { setTimeout as sleep } from "node:timers/promises";
import { prisma } from "@harness/db";
import type { RunRequest } from "@harness/shared";
import { approvalSignal, pendingApprovalQuery, type agentWorkflow } from "@harness/worker";
import { activities, workflowsPath } from "@harness/worker/kit";
import { Client, Connection } from "@temporalio/client";
import { DefaultLogger, NativeConnection, Runtime, Worker } from "@temporalio/worker";
import { EVALS, type Eval, type EvalRun } from "./cases.js";

const QUEUE = "evals";
const RUN_TIMEOUT_MS = Number(process.env.EVAL_TIMEOUT_MINUTES || 6) * 60_000;
const address = process.env.TEMPORAL_ADDRESS || "localhost:7233";
const only = process.argv.slice(2);
const selected = only.length ? EVALS.filter((e) => only.includes(e.name)) : EVALS;
if (selected.length === 0) throw new Error(`No evals named ${only.join(", ")}. Known: ${EVALS.map((e) => e.name).join(", ")}`);

Runtime.install({ logger: new DefaultLogger("WARN") });
const worker = await Worker.create({ connection: await NativeConnection.connect({ address }), taskQueue: QUEUE, workflowsPath, activities });
const client = new Client({ connection: await Connection.connect({ address }) });
const stamp = Date.now().toString(36);

type Row = { name: string; pass: boolean; why: string; seconds: number; steps: number; costUsd: number };
const rows: Row[] = [];

await worker.runUntil(async () => {
  for (const e of selected) {
    process.stdout.write(`▶ ${e.name} … `);
    const row = await runOne(e);
    rows.push(row);
    console.log(`${row.pass ? "PASS" : "FAIL"} (${row.seconds}s)${row.pass ? "" : `: ${row.why}`}`);
  }
});

// Eval users are throwaway: remove what their runs remembered.
const users = { startsWith: `eval-${stamp}-` };
await prisma.memoryFact.deleteMany({ where: { userId: users } });
await prisma.memoryEvent.deleteMany({ where: { userId: users } });

const passed = rows.filter((r) => r.pass).length;
console.log("\n" + "eval".padEnd(20) + "result  steps  cost($)  time(s)  note");
for (const r of rows) {
  console.log(`${r.name.padEnd(20)}${(r.pass ? "PASS" : "FAIL").padEnd(8)}${String(r.steps).padEnd(7)}${r.costUsd.toFixed(4).padEnd(9)}${String(r.seconds).padEnd(9)}${r.pass ? "" : r.why}`);
}
console.log(`\npass rate: ${passed}/${rows.length} (${Math.round((passed / rows.length) * 100)}%)`);
await prisma.$disconnect();
process.exit(passed === rows.length ? 0 : 1);

async function runOne(e: Eval): Promise<Row> {
  const t0 = Date.now();
  const userId = `eval-${stamp}-${e.name}`;
  const key = `eval-${e.name}-${stamp}`;
  const fail = (why: string): Row => ({ name: e.name, pass: false, why, seconds: Math.round((Date.now() - t0) / 1000), steps: 0, costUsd: 0 });
  try {
    await e.setup?.(userId);
    const req: RunRequest = { source: "api", userId, task: e.task, idempotencyKey: key, ...(e.context !== undefined ? { context: e.context } : {}) };
    const h = await client.workflow.start<typeof agentWorkflow>("agentWorkflow", { taskQueue: QUEUE, workflowId: key, args: [req] });

    // Answers approval requests the way the eval says (default: reject), like a human would.
    let done = false;
    const answered = new Set<string>();
    const approver = (async () => {
      while (!done) {
        const p = await h.query(pendingApprovalQuery).catch(() => null);
        if (p && !answered.has(p.approvalId)) {
          answered.add(p.approvalId);
          await h.signal(approvalSignal, e.approve ?? false).catch(() => {});
        }
        await sleep(1_000);
      }
    })();
    const timeout = sleep(RUN_TIMEOUT_MS).then(() => "timeout" as const);
    const result = await Promise.race([h.result(), timeout]);
    done = true;
    await approver;
    if (result === "timeout") {
      await h.terminate("eval timeout").catch(() => {});
      // Terminate skips the workflow's own cleanup, so close the Run row here (the sandbox: docker ps / E2B timeout).
      await prisma.run.updateMany({
        where: { idempotencyKey: key, status: { in: ["RUNNING", "IDLE", "WAITING_APPROVAL"] } },
        data: { status: "FAILED", error: "eval timeout", finishedAt: new Date() },
      });
      return fail(`timed out after ${RUN_TIMEOUT_MS / 60_000} min`);
    }

    const run = await prisma.run.findUnique({
      where: { idempotencyKey: key },
      include: { steps: { orderBy: { index: "asc" } }, userMessages: { orderBy: { index: "asc" } }, approvals: { orderBy: { createdAt: "asc" } } },
    });
    if (!run) return fail("no Run row");
    const data: EvalRun = {
      status: run.status,
      finalText: run.finalText ?? "",
      error: run.error,
      steps: run.steps.map((s) => ({ kind: s.kind, name: s.name, input: s.input, output: s.output })),
      messages: run.userMessages.map((m) => m.text),
      approvals: run.approvals.map((a) => ({ tool: a.tool, status: a.status })),
    };
    const why = e.check(data);
    return { name: e.name, pass: why === null, why: why ?? "", seconds: Math.round((Date.now() - t0) / 1000), steps: result.steps, costUsd: result.costUsd };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}
