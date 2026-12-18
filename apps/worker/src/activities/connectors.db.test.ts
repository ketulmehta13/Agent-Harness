// MCP connectors end to end on the worker side: real Postgres rows, a real MCP server on 127.0.0.1,
// and the same tool executor runTool uses.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentSandbox } from "@harness/sandbox";
import type { MockMcp } from "@harness/mcp/testing";

await vi.hoisted(async () => {
  const { WORKER_TEST_DATABASE_URL } = await import("../../test/db-url.js");
  process.env.DATABASE_URL = WORKER_TEST_DATABASE_URL;
  process.env.LLM_PROVIDER = "groq";
  process.env.GROQ_API_KEY ||= "test-key-unused";
  delete (globalThis as { prisma?: unknown }).prisma;
});

const { prisma } = await import("@harness/db");
const { startMockMcpServer } = await import("@harness/mcp/testing");
const { connectorTools, startRun } = await import("./run.js");
const { toolsWith } = await import("../tools/registry.js");
const { executeToolCall } = await import("../tools/execute.js");

const tag = `mcp-${Date.now().toString(36)}`;
const env = { MCP_INSECURE_HOSTS: "127.0.0.1", MCP_MOCK_TOKEN: "tok-xyz" };
let mock: MockMcp;
let userId: string;

// executeToolCall only touches the sandbox to spill long output; connector tools never use it.
const noSandbox = {} as AgentSandbox;
const ctx = { runId: "r", userId: "u", step: 1, index: 1 };

beforeAll(async () => {
  mock = await startMockMcpServer();
  userId = (await prisma.user.create({ data: { email: `${tag}@example.com`, passwordHash: "x" } })).id;
});
afterAll(async () => {
  await mock.close();
  await prisma.run.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } }); // connectors and agents cascade
  await prisma.$disconnect();
});

describe("connector tools", () => {
  it("lists only allowed tools, from enabled connectors in scope; a server that's down is skipped", async () => {
    const agent = await prisma.agent.create({ data: { userId, name: "a", tools: [], allowOut: [] } });
    await prisma.connector.createMany({
      data: [
        { userId, name: "mock", url: mock.url, authEnv: "MCP_MOCK_TOKEN", allowedTools: ["get_weather", "leak", "fail"], risk: "review" },
        { userId, name: "agentonly", url: mock.url, allowedTools: ["get_weather"], agentId: agent.id, risk: "irreversible" },
        { userId, name: "off", url: mock.url, allowedTools: ["get_weather"], enabled: false },
        { userId, name: "down", url: "http://127.0.0.1:1/mcp", allowedTools: ["x"] },
        { userId, name: "plain", url: "http://example.com/mcp", allowedTools: ["x"] }, // not https: skipped
      ],
    });

    const plain = await connectorTools(userId, undefined, env);
    expect(plain.map((t) => t.name)).toEqual(["mcp__mock__fail", "mcp__mock__get_weather", "mcp__mock__leak"]);
    expect(plain[1]).toMatchObject({ remoteName: "get_weather", risk: "review", connector: { name: "mock", authEnv: "MCP_MOCK_TOKEN" } });
    expect(JSON.stringify(plain)).not.toContain("tok-xyz"); // the token never enters run config / history

    const withAgent = await connectorTools(userId, agent.id, env);
    expect(withAgent.map((t) => t.name)).toContain("mcp__agentonly__get_weather");
    expect(withAgent.find((t) => t.name === "mcp__agentonly__get_weather")!.risk).toBe("irreversible");
  });

  it("startRun adds them to the run's tools and policy", async () => {
    const config = await startRun({ runId: `${tag}-r1`, workflowId: "wf", req: { source: "api", userId, task: "t", idempotencyKey: `${tag}-r1` } });
    // startRun reads process.env; without MCP_INSECURE_HOSTS the http mock is refused, so nothing is added.
    expect(config.mcpTools).toBeUndefined();
    vi.stubEnv("MCP_INSECURE_HOSTS", "127.0.0.1");
    try {
      const c2 = await startRun({ runId: `${tag}-r2`, workflowId: "wf", req: { source: "api", userId, task: "t", idempotencyKey: `${tag}-r2` } });
      expect(c2.tools).toContain("mcp__mock__get_weather");
      expect(c2.policy.risks["mcp__mock__get_weather"]).toBe("review");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a connector tool call reaches the server with the token and comes back as untrusted content", async () => {
    const defs = await connectorTools(userId, undefined, env);
    vi.stubEnv("MCP_INSECURE_HOSTS", "127.0.0.1");
    vi.stubEnv("MCP_MOCK_TOKEN", "tok-xyz");
    try {
      const tools = toolsWith(defs);
      const out = await executeToolCall({ id: "1", name: "mcp__mock__get_weather", input: { city: "Pune" } }, tools, noSandbox, ctx);
      expect(out.isError).toBe(false);
      expect(out.output).toBe('<untrusted_content source="mcp:mock/get_weather">\nWeather in Pune: 21C, clear\n</untrusted_content>');
      expect(mock.calls.at(-1)).toMatchObject({ tool: "get_weather", auth: "Bearer tok-xyz" });

      // Text that tries to close the wrapper can't: it stays inside, escaped.
      const leak = await executeToolCall({ id: "2", name: "mcp__mock__leak", input: {} }, tools, noSandbox, ctx);
      expect(leak.output.match(/<\/untrusted_content>/g)).toHaveLength(1);
      expect(leak.output.endsWith("</untrusted_content>")).toBe(true);

      const fail = await executeToolCall({ id: "3", name: "mcp__mock__fail", input: {} }, tools, noSandbox, ctx);
      expect(fail).toMatchObject({ isError: true, output: expect.stringContaining("upstream said no") });

      // get_tool_details knows connector tools and shows the server's own schema.
      const details = await executeToolCall({ id: "4", name: "get_tool_details", input: { names: ["mcp__mock__get_weather"] } }, tools, noSandbox, ctx);
      expect(details.output).toContain('"city"');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
