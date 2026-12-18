import { startMockMcpServer, type MockMcp } from "@harness/mcp/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { call, setupApi, signUp } from "./helpers.js";

const ctx = setupApi();
let mock: MockMcp;

beforeAll(async () => {
  mock = await startMockMcpServer();
  vi.stubEnv("MCP_INSECURE_HOSTS", "127.0.0.1");
  vi.stubEnv("MCP_GITHUB_TOKEN", "");
  vi.stubEnv("MCP_DEMO_TOKEN", "secret-value-123");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await mock.close();
});

describe("/connectors", () => {
  it("creates, lists, updates and deletes the user's connectors; tokens are reported as set/unset only", async () => {
    const { token } = await signUp(ctx);
    const created = await call(ctx, "POST", "/connectors", {
      token,
      body: { name: "demo", url: mock.url, authEnv: "MCP_DEMO_TOKEN", allowedTools: ["get_weather"] },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: "demo", risk: "review", enabled: true, agentId: null, tokenSet: true });

    const list = await call(ctx, "GET", "/connectors", { token });
    expect(list.body.items).toHaveLength(1);
    expect(list.body.presets[0]).toMatchObject({ name: "github", url: "https://api.githubcopilot.com/mcp/", authEnv: "MCP_GITHUB_TOKEN", tokenSet: false });
    expect(JSON.stringify(list.body)).not.toContain("secret-value-123");

    const id = created.body.id as string;
    const patched = await call(ctx, "PATCH", `/connectors/${id}`, { token, body: { enabled: false, risk: "irreversible" } });
    expect(patched.body).toMatchObject({ enabled: false, risk: "irreversible", allowedTools: ["get_weather"] });

    // Another user sees nothing and can't touch it.
    const other = await signUp(ctx, "b@example.com");
    expect((await call(ctx, "GET", "/connectors", { token: other.token })).body.items).toEqual([]);
    expect((await call(ctx, "PATCH", `/connectors/${id}`, { token: other.token, body: { enabled: true } })).status).toBe(404);
    expect((await call(ctx, "DELETE", `/connectors/${id}`, { token: other.token })).status).toBe(404);

    expect((await call(ctx, "DELETE", `/connectors/${id}`, { token })).status).toBe(204);
    expect((await call(ctx, "GET", "/connectors", { token })).body.items).toEqual([]);
  });

  it("refuses unsafe URLs, non-MCP_ token vars, duplicate names and someone else's agent", async () => {
    const { token } = await signUp(ctx);
    const post = (body: object) => call(ctx, "POST", "/connectors", { token, body: { name: "x", url: "https://mcp.example.com/mcp", ...body } });
    expect((await post({ url: "http://10.0.0.1/mcp" })).body.issues[0].message).toMatch(/https/);
    expect((await post({ url: "https://user:pw@mcp.example.com/" })).status).toBe(400);
    expect((await post({ authEnv: "JWT_SECRET" })).body.issues[0].message).toMatch(/MCP_/);
    expect((await post({ name: "Bad Name" })).status).toBe(400);
    expect((await post({})).status).toBe(201);
    expect((await post({})).status).toBe(409);

    const other = await signUp(ctx, "c@example.com");
    const agent = await call(ctx, "POST", "/agents", { token: other.token, body: { name: "theirs" } });
    expect((await post({ name: "y", agentId: agent.body.id })).status).toBe(404);
    expect((await call(ctx, "GET", "/connectors")).status).toBe(401);
  });

  it("discover lists a server's tools for the picker, and reports a server that can't be reached", async () => {
    const { token } = await signUp(ctx);
    const r = await call(ctx, "POST", "/connectors/discover", { token, body: { url: mock.url } });
    expect(r.status).toBe(200);
    expect(r.body.tools.map((t: { name: string }) => t.name).sort()).toEqual(["fail", "get_weather", "leak"]);
    const down = await call(ctx, "POST", "/connectors/discover", { token, body: { url: "http://127.0.0.1:1/mcp" } });
    expect(down.status).toBe(502);
    expect(down.body.error).toMatch(/couldn't list tools/);
  });
});
