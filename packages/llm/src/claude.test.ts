import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { ClaudeProvider } from "./claude.js";
import type { MessagesClient } from "./claude.js";
import { LLMStopError } from "./provider.js";
import type { ChatRequest } from "./provider.js";

type CreateParams = Anthropic.Beta.MessageCreateParamsNonStreaming;

function fakeClient(response: Partial<Anthropic.Beta.BetaMessage>) {
  const calls: CreateParams[] = [];
  const client: MessagesClient = {
    beta: {
      messages: {
        create: async (params) => {
          calls.push(params);
          return {
            model: "claude-opus-5-5",
            stop_reason: "end_turn",
            stop_details: null,
            content: [],
            usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 7 },
            ...response,
          } as Anthropic.Beta.BetaMessage;
        },
      },
    },
  };
  return { client, calls };
}

const baseReq: ChatRequest = {
  system: "sys",
  model: "claude-opus-5-5",
  effort: "high",
  tools: [
    { name: "bash", description: "run", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
    // A name-only stub: open schema, so it can't be strict.
    { name: "read_file", description: "read", inputSchema: { type: "object" } },
  ],
  messages: [{ role: "user", content: "hi" }],
};

describe("ClaudeProvider", () => {
  it("builds a cached, strict, auto-tool request with fallbacks", async () => {
    const { client, calls } = fakeClient({ content: [{ type: "text", text: "done", citations: null }] as never });
    await new ClaudeProvider(client).chat(baseReq);
    const p = calls[0]!;
    expect(p.system).toEqual([{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }]);
    expect(p.tools?.[0]).toMatchObject({ name: "bash", strict: true });
    expect(p.tools?.[1]).toMatchObject({ name: "read_file", strict: false });
    expect(p.tool_choice).toEqual({ type: "auto" });
    expect(p.output_config).toEqual({ effort: "high" });
    expect(p.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(p.fallbacks).toBe("default");
    expect(p.max_tokens).toBe(16_000);
    expect(p).not.toHaveProperty("thinking");
  });

  it("omits tools and tool_choice on a tool-less call", async () => {
    const { client, calls } = fakeClient({ content: [{ type: "text", text: "summary", citations: null }] as never });
    await new ClaudeProvider(client).chat({ ...baseReq, tools: [] });
    expect(calls[0]).not.toHaveProperty("tools");
    expect(calls[0]).not.toHaveProperty("tool_choice");
  });

  it("omits fallbacks when disabled", async () => {
    const { client, calls } = fakeClient({ content: [] });
    await new ClaudeProvider(client, { refusalFallback: false }).chat(baseReq);
    expect(calls[0]).not.toHaveProperty("fallbacks");
    expect(calls[0]).not.toHaveProperty("betas");
  });

  it("returns a final answer with usage and raw content", async () => {
    const content = [{ type: "text", text: "the answer", citations: null }];
    const { client } = fakeClient({ content: content as never });
    const res = await new ClaudeProvider(client).chat(baseReq);
    expect(res).toMatchObject({ type: "final", text: "the answer", model: "claude-opus-5-5" });
    expect(res.usage).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 7 });
    expect(res.providerData).toEqual(content);
  });

  it("returns tool calls", async () => {
    const { client } = fakeClient({
      stop_reason: "tool_use",
      content: [
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "text", text: "running it", citations: null },
        { type: "tool_use", id: "tu_1", name: "bash", input: { command: "ls" } },
      ] as never,
    });
    const res = await new ClaudeProvider(client).chat(baseReq);
    expect(res.type).toBe("tool_calls");
    if (res.type !== "tool_calls") return;
    expect(res.calls).toEqual([{ id: "tu_1", name: "bash", input: { command: "ls" } }]);
    expect(res.text).toBe("running it");
  });

  it("replays providerData unchanged and maps tool results", async () => {
    const raw = [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "tu_1", name: "bash", input: { command: "ls" } },
    ];
    const { client, calls } = fakeClient({ content: [] });
    await new ClaudeProvider(client).chat({
      ...baseReq,
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", toolCalls: [{ id: "tu_1", name: "bash", input: { command: "ls" } }], providerData: raw },
        { role: "tool", results: [{ toolCallId: "tu_1", output: "a.txt", isError: false }] },
      ],
    });
    const msgs = calls[0]!.messages;
    expect(msgs[1]).toEqual({ role: "assistant", content: raw });
    expect(msgs[2]).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "tu_1", content: "a.txt", is_error: false }],
    });
  });

  it("throws LLMStopError on refusal and max_tokens", async () => {
    const refusal = fakeClient({
      stop_reason: "refusal",
      stop_details: { type: "refusal", category: "cyber", explanation: "nope" } as never,
    });
    await expect(new ClaudeProvider(refusal.client).chat(baseReq)).rejects.toMatchObject({
      name: "LLMStopError",
      reason: "refusal",
    });
    const cut = fakeClient({ stop_reason: "max_tokens" });
    await expect(new ClaudeProvider(cut.client).chat(baseReq)).rejects.toBeInstanceOf(LLMStopError);
  });
});
