// Phase 4: answer a run's pending approval.
//   pnpm approve-run <runId> yes|no        runId as printed by start-run (run-xxxx); the bare key works too
import { approvalSignal, pendingApprovalQuery } from "@harness/worker";
import { runWorkflowId } from "@harness/shared";
import { Client, Connection } from "@temporalio/client";

async function main(): Promise<number> {
  const [idArg, answer] = process.argv.slice(2);
  if (!idArg || (answer !== "yes" && answer !== "no")) {
    console.error("usage: pnpm approve-run <runId> yes|no");
    return 2;
  }
  const runId = idArg.startsWith("run-") ? idArg : runWorkflowId(idArg);

  const connection = await Connection.connect({ address: process.env.TEMPORAL_ADDRESS || "localhost:7233" });
  try {
    const handle = new Client({ connection }).workflow.getHandle(runId);
    const { status } = await handle.describe();
    if (status.name !== "RUNNING") {
      console.error(`${runId} is ${status.name}, not running.`);
      return 1;
    }
    // Ask the workflow what it's waiting on, so you see exactly what you're approving.
    const pending = await handle.query(pendingApprovalQuery);
    if (!pending) {
      console.error(`${runId} is not waiting for an approval right now.`);
      return 1;
    }
    console.log(`${pending.approvalId}: ${pending.tool} ${JSON.stringify(pending.input)}`);
    await handle.signal(approvalSignal, answer === "yes");
    console.log(answer === "yes" ? "approved" : "rejected");
    return 0;
  } finally {
    await connection.close();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
