// Rule 4: secrets live in the worker's env only. They must never reach anything the model sees
// (system prompt, first message, tool list, run config) or the sandbox it controls.
// Sentinel values make a leak easy to spot: if one shows up anywhere, the test names it.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { OpenAICompatProvider } from "@harness/llm";

const SECRETS = {
  GROQ_API_KEY: "SENTINEL-groq-key",
  ANTHROPIC_API_KEY: "SENTINEL-anthropic-key",
  E2B_API_KEY: "SENTINEL-e2b-key",
  JWT_SECRET: "SENTINEL-jwt-secret",
  GITHUB_WEBHOOK_SECRET: "SENTINEL-webhook-secret",
};
const leaks = (value: unknown) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return Object.values(SECRETS).filter((s) => text.includes(s));
};

// Capture what the worker hands the sandbox factory, instead of starting a real container.
const sandboxCalls = vi.hoisted(() => [] as unknown[]);
vi.mock("@harness/sandbox", () => ({
  sandboxFromEnv: async (opts: unknown) => {
    sandboxCalls.push(opts);
    return { id: "sbx-test", describe: () => "fake sandbox" };
  },
  connectSandboxFromEnv: async () => ({ id: "sbx-test" }),
}));

const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const [k, v] of Object.entries(SECRETS)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("secrets never reach the model or the sandbox (rule 4)", () => {
  it("run config, system prompt, first message and tool schemas contain no secret", async () => {
    const { runConfig } = await import("../activities/run.js");
    const { systemPrompt, firstMessage, DEFAULT_ENVIRONMENT } = await import("./agent-core.js");
    const { offeredToolSchemas } = await import("../tools/registry.js");

    const agent = { systemPrompt: "Be brief.", model: null, tools: [], maxSteps: 10, allowOut: ["github.com"] };
    // runConfig gets the whole env, secrets included: it must pick settings, not copy values.
    const config = runConfig(agent, process.env);
    const prompt = systemPrompt(DEFAULT_ENVIRONMENT, config.instructions, [{ name: "research", description: "how to research" }]);
    const first = firstMessage("summarize the repo", { issue: { title: "t" } }, 0);
    const tools = offeredToolSchemas(config.tools);

    expect(leaks(config)).toEqual([]);
    expect(leaks(prompt)).toEqual([]);
    expect(leaks(first)).toEqual([]);
    expect(leaks(tools)).toEqual([]);
  });

  it("creating the sandbox passes no env and no secret", async () => {
    const { createSandbox } = await import("../activities/sandbox.js");
    await createSandbox({ runId: "r-secrets", allowOut: ["github.com"] });

    expect(sandboxCalls).toHaveLength(1);
    // No env goes in: the factory reads SANDBOX/SANDBOX_IMAGE itself, and Docker/E2B never receive
    // the worker's environment.
    expect(sandboxCalls[0]).toEqual({ runId: "r-secrets", allowOut: ["github.com"] });
    expect(leaks(sandboxCalls)).toEqual([]);
  });

  it("the LLM API key goes in the Authorization header only, never in the request body", async () => {
    const sent: RequestInit[] = [];
    const p = new OpenAICompatProvider({
      baseUrl: "https://example.test/v1",
      apiKey: SECRETS.GROQ_API_KEY,
      fetch: (async (_url: string, init?: RequestInit) => {
        sent.push(init!);
        const body = { model: "m", choices: [{ finish_reason: "stop", message: { content: "hi" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
        return new Response(JSON.stringify(body), { status: 200 });
      }) as typeof fetch,
    });
    await p.chat({ system: "sys", model: "m", tools: [], messages: [{ role: "user", content: "hi" }] });

    expect(leaks(String(sent[0]!.body))).toEqual([]);
    expect((sent[0]!.headers as Record<string, string>).authorization).toBe(`Bearer ${SECRETS.GROQ_API_KEY}`);
  });
});
