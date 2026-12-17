import type { Msg, ToolCall, ToolSchema } from "@harness/shared";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export type ChatRequest = {
  system: string;
  messages: Msg[];
  tools: ToolSchema[];
  model: string;
  maxTokens?: number;
  /** Reasoning depth. Provider-specific; ignored by providers that don't support it. */
  effort?: Effort;
  /** "cheap": a simple step (summary, memory pass). A router may use a smaller model; plain providers ignore it. */
  tier?: "cheap";
};

/** A router moved this call to another provider/model. `from`/`to` are "route/model". */
export type ModelSwitch = { from: string; to: string; reason: string };

export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** Not in the original spec: needed to price cache writes correctly (they cost more than plain input). */
  cacheWriteTokens: number;
};

export type ChatResponse = (
  | { type: "final"; text: string }
  | { type: "tool_calls"; calls: ToolCall[]; text?: string }
) & {
  usage: Usage;
  /** Model that actually answered (can differ from the request when a refusal fallback ran). */
  model: string;
  /** Raw provider content to replay unchanged in the next request (e.g. Claude thinking blocks). */
  providerData?: unknown;
  /** Set by RouterProvider when the call left the primary provider (in order). */
  switches?: ModelSwitch[];
};

export interface LLMProvider {
  chat(req: ChatRequest): Promise<ChatResponse>;
}

/** The model stopped without a usable answer: a safety refusal, or it ran out of output tokens. */
export class LLMStopError extends Error {
  constructor(
    readonly reason: "refusal" | "max_tokens" | "other",
    message: string,
  ) {
    super(message);
    this.name = "LLMStopError";
  }
}
