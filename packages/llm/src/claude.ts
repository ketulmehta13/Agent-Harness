import Anthropic from "@anthropic-ai/sdk";
import type { Msg, ToolCall } from "@harness/shared";
import { LLMStopError } from "./provider.js";
import type { ChatRequest, ChatResponse, LLMProvider } from "./provider.js";

type BetaMessageParam = Anthropic.Beta.BetaMessageParam;
type BetaContentBlockParam = Anthropic.Beta.BetaContentBlockParam;
type BetaTool = Anthropic.Beta.BetaTool;
type BetaInputSchema = Anthropic.Beta.BetaTool.InputSchema;
type CreateParams = Anthropic.Beta.MessageCreateParamsNonStreaming;

/** The one SDK method we use. Typed narrowly so tests can pass a fake client. */
export type MessagesClient = {
  beta: { messages: { create(params: CreateParams): Promise<Anthropic.Beta.BetaMessage> } };
};

export type ClaudeProviderOptions = {
  /**
   * Server-side refusal fallback: if a safety classifier declines, the API re-runs the
   * request on a fallback model inside the same call. On by default (Anthropic's recommendation).
   */
  refusalFallback?: boolean;
  /** Use this key instead of resolving credentials from the environment (a user's own key). */
  apiKey?: string;
};

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export class ClaudeProvider implements LLMProvider {
  private readonly client: MessagesClient;
  private readonly refusalFallback: boolean;

  // `new Anthropic()` resolves credentials itself: ANTHROPIC_API_KEY, or an `ant auth login` profile.
  constructor(client?: MessagesClient, opts: ClaudeProviderOptions = {}) {
    this.client = client ?? new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
    this.refusalFallback = opts.refusalFallback ?? true;
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const params: CreateParams = {
      model: req.model,
      max_tokens: req.maxTokens ?? 16_000,
      // Cache breakpoint on the system prompt caches the whole stable prefix (tools render before system).
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      ...(req.tools.length > 0
        ? {
            tools: req.tools.map(
              (t): BetaTool => ({
                name: t.name,
                description: t.description,
                input_schema: t.inputSchema as BetaInputSchema,
                // Strict guarantees inputs match the schema (we still re-validate with zod). Only closed
                // schemas qualify: name-only tool stubs ({type:"object"}) are sent non-strict.
                strict: t.inputSchema.additionalProperties === false,
              }),
            ),
            // Opus 5.5 rejects forced tool use ("any"/"tool"); "auto" lets the model choose.
            tool_choice: { type: "auto" as const },
          }
        : {}),
      messages: req.messages.map(toClaudeMessage),
      // Top-level breakpoint: also caches the growing (append-only) history between calls.
      cache_control: { type: "ephemeral" },
      ...(req.effort ? { output_config: { effort: req.effort } } : {}),
      ...(this.refusalFallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
    };

    const res = await this.client.beta.messages.create(params);

    if (res.stop_reason === "refusal") {
      const why = res.stop_details?.explanation ?? "no explanation given";
      throw new LLMStopError("refusal", `Model refused (${res.stop_details?.category ?? "unknown"}): ${why}`);
    }
    if (res.stop_reason === "max_tokens") {
      throw new LLMStopError("max_tokens", `Model hit max_tokens (${params.max_tokens}) before finishing.`);
    }

    const text = res.content
      .flatMap((b) => (b.type === "text" ? [b.text] : []))
      .join("")
      .trim();
    const calls: ToolCall[] = res.content.flatMap((b) =>
      b.type === "tool_use" ? [{ id: b.id, name: b.name, input: b.input }] : [],
    );

    const base = {
      model: res.model,
      providerData: res.content,
      usage: {
        inputTokens: res.usage.input_tokens,
        outputTokens: res.usage.output_tokens,
        cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
      },
    };

    if (calls.length > 0) {
      return { type: "tool_calls", calls, ...(text ? { text } : {}), ...base };
    }
    if (res.stop_reason !== "end_turn" && res.stop_reason !== "stop_sequence") {
      throw new LLMStopError("other", `Unexpected stop_reason: ${res.stop_reason}`);
    }
    return { type: "final", text, ...base };
  }
}

function toClaudeMessage(m: Msg): BetaMessageParam {
  switch (m.role) {
    case "user":
      return { role: "user", content: m.content };
    case "assistant": {
      // Replay the raw content when we have it: thinking blocks must come back unchanged.
      if (Array.isArray(m.providerData)) {
        return { role: "assistant", content: m.providerData as BetaContentBlockParam[] };
      }
      const content: BetaContentBlockParam[] = [];
      if (m.text) content.push({ type: "text", text: m.text });
      for (const c of m.toolCalls ?? []) {
        content.push({ type: "tool_use", id: c.id, name: c.name, input: c.input });
      }
      return { role: "assistant", content };
    }
    case "tool":
      // All results of one turn go back in a single user message (keeps parallel tool use working).
      return {
        role: "user",
        content: m.results.map((r) => ({
          type: "tool_result" as const,
          tool_use_id: r.toolCallId,
          content: r.output,
          is_error: r.isError,
        })),
      };
  }
}
