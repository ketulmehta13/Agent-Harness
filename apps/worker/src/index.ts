// Temporal worker: polls the task queue, runs agentWorkflow (bundled, deterministic) and the activities.
// Start: pnpm worker. Kill it any time; a restarted worker picks up every in-flight run where it stopped.
import { fileURLToPath } from "node:url";
import { TASK_QUEUE } from "@harness/shared";
import { NativeConnection, Worker } from "@temporalio/worker";
import * as activities from "./activities/index.js";

const address = process.env.TEMPORAL_ADDRESS || "localhost:7233";
const connection = await NativeConnection.connect({ address });

const worker = await Worker.create({
  connection,
  namespace: "default",
  taskQueue: TASK_QUEUE,
  // Temporal bundles this entry (webpack + swc) into an isolated, deterministic V8 context.
  workflowsPath: fileURLToPath(new URL("./workflows/index.ts", import.meta.url)),
  activities,
});

console.log(`[worker] pid ${process.pid} polling "${TASK_QUEUE}" on ${address} (sandbox: ${process.env.SANDBOX || "local"})`);
// run() resolves after a graceful shutdown (Ctrl+C / SIGTERM); a hard kill just stops it.
await worker.run();
await connection.close();
