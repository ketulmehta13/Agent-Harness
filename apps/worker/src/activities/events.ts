import { runChannel } from "@harness/shared";
import type { RunEvent } from "@harness/shared";
import { redisClient } from "./context.js";

/**
 * Publishes a RunEvent on Redis `run:<workflowId>` (read by start-run and the API's SSE stream).
 * Keyed by workflow id, not run id: a thread's runs share one workflow id, so one stream follows the thread.
 * Pub/sub is fire-and-forget: a retry may deliver an event twice, which consumers must tolerate.
 */
export async function publishEvent(input: { workflowId: string; event: RunEvent }): Promise<void> {
  await redisClient().publish(runChannel(input.workflowId), JSON.stringify(input.event));
}
