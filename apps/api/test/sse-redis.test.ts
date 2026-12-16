// SSE over the real Redis bus (runs.test.ts covers the same route with an in-memory fake).
// Publishes on a unique channel, so it's safe against the dev Redis. Skipped when Redis is down.
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { afterAll, describe, expect, it } from "vitest";
import { redisEventBus } from "../src/services/events.js";
import { insertRun, setupApi, signUp } from "./helpers.js";

const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";

async function redisUp() {
  const probe = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
  try {
    await probe.connect();
    return (await probe.ping()) === "PONG";
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}
const hasRedis = await redisUp();

describe.skipIf(!hasRedis)("GET /runs/:id/stream over real Redis", () => {
  const ctx = setupApi();
  const pub = new Redis(REDIS_URL);
  const bus = redisEventBus(REDIS_URL);

  afterAll(async () => {
    await bus.close();
    pub.disconnect();
  });

  it("delivers published events, ends on a final status, and unsubscribes", async () => {
    // setupApi's beforeEach swaps in a fake bus; put the real one back for this test.
    ctx.events = { bus, emit: (channel, event) => void pub.publish(channel, JSON.stringify(event)), count: () => 0 };
    const { token, userId } = await signUp(ctx);
    const id = `sse-${randomUUID()}`;
    await insertRun(ctx, userId, { id });
    const channel = `run:wf-${id}`;

    const res = await fetch(`${ctx.base}/runs/${id}/stream`, { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let published = false;
    const timer = setTimeout(() => void reader.cancel(), 5_000);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      // The first data line means the subscription exists: publish through Redis now.
      if (!published && text.includes("data:")) {
        published = true;
        await pub.publish(channel, JSON.stringify({ type: "llm", step: 1, text: "thinking" }));
        await pub.publish(channel, JSON.stringify({ type: "status", status: "COMPLETED" }));
      }
    }
    clearTimeout(timer);

    const events = text
      .split("\n\n")
      .filter((b) => b.startsWith("data: "))
      .map((b) => JSON.parse(b.slice(6)));
    expect(events).toEqual([
      { type: "status", status: "RUNNING" },
      { type: "llm", step: 1, text: "thinking" },
      { type: "status", status: "COMPLETED" },
    ]);

    // The stream's end released the Redis subscription: nobody listens on the channel anymore.
    let subscribers = -1;
    for (let i = 0; i < 20 && subscribers !== 0; i++) {
      const [, n] = (await pub.call("PUBSUB", "NUMSUB", channel)) as [string, number];
      subscribers = Number(n);
      if (subscribers !== 0) await new Promise((r) => setTimeout(r, 50));
    }
    expect(subscribers).toBe(0);
  });
});
