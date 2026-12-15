import type { Msg, ToolCall } from "@harness/shared";
import { LLMStopError } from "./provider.js";
import type { ChatRequest, ChatResponse, LLMProvider } from "./provider.js";

/**
 * Provider for any OpenAI-compatible /chat/completions API (Groq, Ollama, OpenRouter, Gemini's
 * compat endpoint). Plain fetch, no SDK. Written against Groq's documented format.
 */
export type OpenAICompatOptions = {
  baseUrl: string;
  apiKey: string;
  /** Default 4096. Free tiers count it against tokens-per-minute, so keep it modest. */
  maxTokens?: number;
  /** Retries on 429 / 5xx / malformed tool-call generations. Default 5. */
  maxRetries?: number;
  /** Injectable for tests. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

type WireToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type WireMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: WireToolCall[] }
  // No `name` field: Groq documents messages[].name as a 400.
  | { role: "tool"; tool_call_id: string; content: string };

type WireResponse = {
  model: string;
  choices: { finish_reason: string; message: { content: string | null; tool_calls?: WireToolCall[] } }[];
  usage?: { prompt_tokens: number; completion_tokens: number; prompt_tokens_details?: { cached_tokens?: number } };
};

const MAX_WAIT_MS = 65_000;

export class OpenAICompatProvider implements LLMProvider {
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: OpenAICompatOptions) {
    this.fetch = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const body = {
      model: req.model,
      max_completion_tokens: req.maxTokens ?? this.opts.maxTokens ?? 4096,
      messages: [{ role: "system", content: req.system } as WireMessage, ...req.messages.flatMap(toWire)],
      // A tool-less call (e.g. summarizing history) must omit the fields: OpenAI-style APIs reject `tools: []`.
      ...(req.tools.length > 0
        ? {
            tools: req.tools.map((t) => ({
              type: "function",
              function: { name: t.name, description: t.description, parameters: t.inputSchema },
            })),
            tool_choice: "auto",
          }
        : {}),
      // `effort` is ignored: reasoning controls differ per compat provider and aren't verified yet.
    };

    const res = await this.post(body);
    const choice = res.choices[0];
    if (!choice) throw new Error("LLM response had no choices");
    if (choice.finish_reason === "length") {
      throw new LLMStopError("max_tokens", `Model hit max tokens (${body.max_completion_tokens}).`);
    }
    if (choice.finish_reason === "content_filter") {
      throw new LLMStopError("refusal", "Response blocked by the provider's content filter.");
    }

    // OpenAI-style prompt_tokens includes cached tokens; our Usage keeps them separate.
    const cached = res.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    const base = {
      model: res.model || req.model,
      usage: {
        inputTokens: (res.usage?.prompt_tokens ?? 0) - cached,
        outputTokens: res.usage?.completion_tokens ?? 0,
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
      },
    };

    const text = (choice.message.content ?? "").trim();
    const calls: ToolCall[] = (choice.message.tool_calls ?? []).map((c) => ({
      id: c.id,
      name: c.function.name,
      input: parseArgs(c.function.arguments),
    }));
    if (calls.length > 0) return { type: "tool_calls", calls, ...(text ? { text } : {}), ...base };
    return { type: "final", text, ...base };
  }

  private async post(body: unknown): Promise<WireResponse> {
    const maxRetries = this.opts.maxRetries ?? 5;
    for (let attempt = 0; ; attempt++) {
      const r = await this.fetch(`${this.opts.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.apiKey}` },
        body: JSON.stringify(body),
      });
      if (r.ok) return (await r.json()) as WireResponse;

      const text = await r.text();
      // 429: rate limit (free tiers are tight). 5xx: transient. 400 with failed_generation:
      // the model emitted a broken tool call (Groq), and a fresh sample usually works.
      const retryable =
        r.status === 429 || r.status >= 500 || (r.status === 400 && text.includes("failed_generation"));
      if (r.status === 413) {
        // Not retryable: the request alone exceeds the plan's tokens-per-minute, so waiting can't help.
        throw new Error(
          `LLM API 413: request is larger than the provider allows per minute (${errorMessage(text)}). ` +
            "The conversation grew too big for this plan: lower TOOL_OUTPUT_MAX_CHARS in .env, use a shorter task, or a bigger tier.",
        );
      }
      if (!retryable || attempt >= maxRetries) {
        throw new Error(`LLM API ${r.status}: ${errorMessage(text)}`);
      }
      await this.sleep(waitMs(r.headers.get("retry-after"), attempt));
    }
  }
}

function toWire(m: Msg): WireMessage[] {
  switch (m.role) {
    case "user":
      return [{ role: "user", content: m.content }];
    case "assistant":
      return [
        {
          role: "assistant",
          content: m.text ?? null,
          ...(m.toolCalls?.length
            ? {
                tool_calls: m.toolCalls.map((c) => ({
                  id: c.id,
                  type: "function" as const,
                  function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
                })),
              }
            : {}),
        },
      ];
    case "tool":
      // One message per result (OpenAI format), unlike Claude's single user message.
      return m.results.map((r) => ({
        role: "tool" as const,
        tool_call_id: r.toolCallId,
        content: r.isError ? `ERROR: ${r.output}` : r.output,
      }));
  }
}

/** Arguments arrive as a JSON string. Bad JSON is passed through raw so zod reports it to the model. */
function parseArgs(raw: string): unknown {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return raw;
  }
}

function waitMs(retryAfter: string | null, attempt: number): number {
  const secs = retryAfter ? Number(retryAfter) : NaN;
  const ms = Number.isFinite(secs) ? secs * 1000 : 2 ** attempt * 1000;
  return Math.min(Math.max(ms, 500), MAX_WAIT_MS);
}

function errorMessage(body: string): string {
  try {
    const j = JSON.parse(body) as { error?: { message?: string } };
    return j.error?.message ?? body.slice(0, 500);
  } catch {
    return body.slice(0, 500);
  }
}
