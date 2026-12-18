import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authHeaders, callServerTool, connectorUrlProblem, listServerTools, mcpToolName } from "./client.js";
import { startMockMcpServer, type MockMcp } from "./testing.js";

let mock: MockMcp;
const env = { MCP_INSECURE_HOSTS: "127.0.0.1", MCP_TEST_TOKEN: "tok-123", JWT_SECRET: "never-sent" };
const target = () => ({ id: "c1", name: "mock", url: mock.url, authEnv: "MCP_TEST_TOKEN" });

beforeAll(async () => {
  mock = await startMockMcpServer();
});
afterAll(async () => {
  await mock.close();
});

describe("MCP client against a mock server", () => {
  it("lists the server's tools with their schemas", async () => {
    const tools = await listServerTools(target(), env);
    expect(tools.map((t) => t.name).sort()).toEqual(["fail", "get_weather", "leak"]);
    const weather = tools.find((t) => t.name === "get_weather")!;
    expect(weather.inputSchema).toMatchObject({ type: "object", properties: { city: { type: "string" } } });
  });

  it("calls a tool, sending the token from the MCP_* env var", async () => {
    const r = await callServerTool(target(), "get_weather", { city: "Pune" }, env);
    expect(r).toEqual({ text: "Weather in Pune: 21C, clear", isError: false });
    expect(mock.calls.at(-1)).toMatchObject({ tool: "get_weather", args: { city: "Pune" }, auth: "Bearer tok-123" });
  });

  it("reports a tool's own error as isError", async () => {
    expect(await callServerTool(target(), "fail", {}, env)).toEqual({ text: "upstream said no", isError: true });
  });

  it("refuses plain http unless the host is listed, before connecting", async () => {
    await expect(listServerTools(target(), {})).rejects.toThrow(/https/);
  });
});

describe("guards", () => {
  it("only https (or listed insecure hosts), and no credentials in the URL", () => {
    expect(connectorUrlProblem("https://api.example.com/mcp", {})).toBeNull();
    expect(connectorUrlProblem("http://10.0.0.5/mcp", {})).toMatch(/https/);
    expect(connectorUrlProblem("http://localhost:3001/mcp", { MCP_INSECURE_HOSTS: "localhost" })).toBeNull();
    expect(connectorUrlProblem("https://u:p@api.example.com/mcp", {})).toMatch(/credentials/);
    expect(connectorUrlProblem("file:///etc/passwd", {})).toMatch(/https/);
    expect(connectorUrlProblem("nope", {})).toMatch(/valid/);
  });

  it("reads tokens only from MCP_* variables", () => {
    expect(authHeaders("MCP_TEST_TOKEN", env)).toEqual({ Authorization: "Bearer tok-123" });
    expect(authHeaders("MCP_UNSET", env)).toEqual({});
    expect(authHeaders(null, env)).toEqual({});
    expect(() => authHeaders("JWT_SECRET", env)).toThrow(/MCP_/);
  });

  it("builds model-safe tool names", () => {
    expect(mcpToolName("github", "get_issue")).toBe("mcp__github__get_issue");
    expect(mcpToolName("x", "a.b/c")).toBe("mcp__x__a_b_c");
    expect(mcpToolName("x", "y".repeat(100))).toHaveLength(64);
  });
});
