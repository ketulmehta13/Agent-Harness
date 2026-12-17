// Temporal worker: polls the task queue, runs agentWorkflow (bundled, deterministic) and the activities.
// Start: pnpm worker. Kill it any time; a restarted worker picks up every in-flight run where it stopped.
import { fileURLToPath } from "node:url";
import { TASK_QUEUE } from "@harness/shared";
import { NativeConnection, Worker } from "@temporalio/worker";
import * as activities from "./activities/index.js";
import { healthPortFromEnv, startHealthServer } from "./health.js";
import { tracingFromEnv, tracingInterceptor } from "./tracing.js";

// TRACING=otlp|console turns on one span per activity (see tracing.ts); off by default.
const tracing = tracingFromEnv();
const address = process.env.TEMPORAL_ADDRESS || "localhost:7233";
const connection = await NativeConnection.connect({ address });

const worker = await Worker.create({
  connection,
  namespace: "default",
  taskQueue: TASK_QUEUE,
  // Temporal bundles this entry (webpack + swc) into an isolated, deterministic V8 context.
  workflowsPath: fileURLToPath(new URL("./workflows/index.ts", import.meta.url)),
  activities,
  ...(tracing ? { interceptors: { activity: [tracingInterceptor(tracing)] } } : {}),
});

console.log(`[worker] pid ${process.pid} polling "${TASK_QUEUE}" on ${address} (sandbox: ${process.env.SANDBOX || "local"}, tracing: ${process.env.TRACING || "off"})`);
const healthPort = healthPortFromEnv();
const health = healthPort ? startHealthServer(healthPort, () => worker.getState()) : null;
// run() resolves after a graceful shutdown (Ctrl+C / SIGTERM); a hard kill just stops it.
await worker.run();
health?.close();
await connection.close();
// Flush spans still in the batch buffer, so the last steps of a run reach the trace backend.
await tracing?.shutdown();
