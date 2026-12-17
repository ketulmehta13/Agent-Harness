import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { healthPortFromEnv, startHealthServer } from "./health.js";

describe("worker health server", () => {
  it("200 while the worker runs, 503 otherwise, 404 for anything else", async () => {
    let state = "RUNNING";
    const server = startHealthServer(0, () => state);
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const up = await fetch(`${url}/health`);
      expect([up.status, await up.json()]).toEqual([200, { ok: true, state: "RUNNING" }]);
      state = "DRAINING";
      const down = await fetch(`${url}/health`);
      expect([down.status, await down.json()]).toEqual([503, { ok: false, state: "DRAINING" }]);
      expect((await fetch(`${url}/other`)).status).toBe(404);
    } finally {
      server.close();
    }
  });

  it("HEALTH_PORT: unset = off; must be a port number", () => {
    expect(healthPortFromEnv({})).toBeNull();
    expect(healthPortFromEnv({ HEALTH_PORT: "8081" })).toBe(8081);
    expect(() => healthPortFromEnv({ HEALTH_PORT: "http" })).toThrow(/HEALTH_PORT/);
  });
});
