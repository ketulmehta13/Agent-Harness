import { describe, expect, it } from "vitest";
import { providerFromEnv } from "./from-env.js";
import { OpenAICompatProvider } from "./openai-compat.js";
import type { ChatRequest } from "./provider.js";

type Reply = { status: number; body: unknown; headers?: Record<string, string> };

function fakeFetch(replies: Reply[]) {
  const bodies: Record<string, unknown>[] = [];
  const fn = (async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const r = replies.shift();
    if (!r) throw new Error("no more replies");
    return new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers ?? {} });
  }) as typeof fetch;
  return { fn, bodies };
}

const ok = (message: unknown, finish = "stop") => ({
  status: 200,
  body: {
    model: "openai/gpt-oss-120b",
    choices: [{ finish_reason: finish, message }],
    usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 20 } },
  },
});

const req: ChatRequest = {
  system: "sys",
  model: "openai/gpt-oss-120b",
  tools: [{ name: "bash", description: "run", inputSchema: { type: "object", properties: {} } }],
  messages: [
    { role: "user", content: "hi" },
    { role: "assistant", text: "ok", toolCalls: [{ id: "c1", name: "bash", input: { command: "ls" } }] },
    { role: "tool", results: [{ toolCallId: "c1", output: "a.txt", isError: false }] },
  ],
};

function provider(replies: Reply[]) {
  const f = fakeFetch(replies);
  const sleeps: number[] = [];
  const p = new OpenAICompatProvider({
    baseUrl: "https://example.test/v1/",
    apiKey: "k",
    fetch: f.fn,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { p, bodies: f.bodies, sleeps };
}

describe("OpenAICompatProvider", () => {
  it("sends OpenAI-format messages and tools", async () => {
    const { p, bodies } = provider([ok({ content: "done" })]);
    await p.chat(req);
    const b = bodies[0]!;
    expect(b.tool_choice).toBe("auto");
    expect(b.tools).toEqual([
      { type: "function", function: { name: "bash", description: "run", parameters: { type: "object", properties: {} } } },
    ]);
    expect(b.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: "ok",
        tool_calls: [{ id: "c1", type: "function", function: { name: "bash", arguments: '{"command":"ls"}' } }],
      },
      { role: "tool", tool_call_id: "c1", content: "a.txt" },
    ]);
  });

  it("parses a final answer and splits cached tokens out of usage", async () => {
    const { p } = provider([ok({ content: " Primes: 2 3 5 " })]);
    const res = await p.chat(req);
    expect(res).toMatchObject({ type: "final", text: "Primes: 2 3 5", model: "openai/gpt-oss-120b" });
    expect(res.usage).toEqual({ inputTokens: 100, outputTokens: 30, cacheReadTokens: 20, cacheWriteTokens: 0 });
  });

  it("parses tool calls; bad JSON arguments pass through raw for zod to reject", async () => {
    const { p } = provider([
      ok(
        {
          content: null,
          tool_calls: [
            { id: "a", type: "function", function: { name: "bash", arguments: '{"command":"pwd"}' } },
            { id: "b", type: "function", function: { name: "bash", arguments: "{oops" } },
          ],
        },
        "tool_calls",
      ),
    ]);
    const res = await p.chat(req);
    if (res.type !== "tool_calls") throw new Error("expected tool calls");
    expect(res.calls).toEqual([
      { id: "a", name: "bash", input: { command: "pwd" } },
      { id: "b", name: "bash", input: "{oops" },
    ]);
  });

  it("waits and retries on 429 using retry-after", async () => {
    const { p, sleeps } = provider([
      { status: 429, body: { error: { message: "rate limited" } }, headers: { "retry-after": "3" } },
      ok({ content: "done" }),
    ]);
    await expect(p.chat(req)).resolves.toMatchObject({ type: "final" });
    expect(sleeps).toEqual([3000]);
  });

  it("does not retry auth errors and surfaces the API message", async () => {
    const { p, bodies } = provider([{ status: 401, body: { error: { message: "Invalid API Key" } } }]);
    await expect(p.chat(req)).rejects.toThrow("LLM API 401: Invalid API Key");
    expect(bodies).toHaveLength(1);
  });

  it("does not retry 413 (request bigger than the plan allows) and explains the fix", async () => {
    const { p, bodies } = provider([{ status: 413, body: { error: { message: "Limit 8000, Requested 8169" } } }]);
    await expect(p.chat(req)).rejects.toThrow(/TOOL_OUTPUT_MAX_CHARS/);
    expect(bodies).toHaveLength(1);
  });

  it("throws LLMStopError when output is cut off", async () => {
    const { p } = provider([ok({ content: "partial" }, "length")]);
    await expect(p.chat(req)).rejects.toMatchObject({ name: "LLMStopError", reason: "max_tokens" });
  });
});

describe("OpenAICompatProvider without tools", () => {
  it("omits tools and tool_choice (OpenAI-style APIs reject an empty list)", async () => {
    const { p, bodies } = provider([ok({ content: "summary" })]);
    await p.chat({ ...req, tools: [] });
    expect(bodies[0]).not.toHaveProperty("tools");
    expect(bodies[0]).not.toHaveProperty("tool_choice");
  });
});

describe("providerFromEnv", () => {
  it("picks groq with its default model", () => {
    const s = providerFromEnv({ LLM_PROVIDER: "groq", GROQ_API_KEY: "k" });
    expect(s.provider).toBeInstanceOf(OpenAICompatProvider);
    expect(s.model).toBe("openai/gpt-oss-120b");
  });

  it("sets a small tool-output cap for groq, 10k for claude, overridable", () => {
    expect(providerFromEnv({ GROQ_API_KEY: "k" }).maxToolOutputChars).toBe(3_000);
    expect(providerFromEnv({ LLM_PROVIDER: "claude" }).maxToolOutputChars).toBe(10_000);
    expect(providerFromEnv({ GROQ_API_KEY: "k", TOOL_OUTPUT_MAX_CHARS: "5000" }).maxToolOutputChars).toBe(5_000);
  });

  it("compacts early on groq (8K request ceiling), late on claude, overridable", () => {
    expect(providerFromEnv({ GROQ_API_KEY: "k" }).compactAtTokens).toBe(5_000);
    expect(providerFromEnv({ LLM_PROVIDER: "claude" }).compactAtTokens).toBe(100_000);
    expect(providerFromEnv({ GROQ_API_KEY: "k", COMPACT_AT_TOKENS: "3000" }).compactAtTokens).toBe(3_000);
  });

  it("errors clearly when the groq key is missing", () => {
    expect(() => providerFromEnv({ LLM_PROVIDER: "groq" })).toThrow(/GROQ_API_KEY is empty/);
  });

  it("honours LLM_MODEL and rejects unknown providers", () => {
    expect(providerFromEnv({ GROQ_API_KEY: "k", LLM_MODEL: "openai/gpt-oss-20b" }).model).toBe("openai/gpt-oss-20b");
    expect(() => providerFromEnv({ LLM_PROVIDER: "nope" })).toThrow(/Unknown LLM_PROVIDER/);
  });
});
