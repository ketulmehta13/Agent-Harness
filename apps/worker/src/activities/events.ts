import { runChannel } from "@harness/shared";
import type { RunEvent } from "@harness/shared";
import { redisClient } from "./context.js";

/**
 * Publishes a RunEvent on Redis `run:<runId>` (consumed by start-run now, the API's SSE in Phase 5).
 * Pub/sub is fire-and-forget: a retry may deliver an event twice, which consumers must tolerate.
 */
export async function publishEvent(input: { runId: string; event: RunEvent }): Promise<void> {
  await redisClient().publish(runChannel(input.runId), JSON.stringify(input.event));
}
