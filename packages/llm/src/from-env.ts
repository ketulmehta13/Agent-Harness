import { ClaudeProvider } from "./claude.js";
import { OpenAICompatProvider } from "./openai-compat.js";
import { RouterProvider } from "./router.js";
import type { Effort, LLMProvider } from "./provider.js";

export type ProviderSetup = {
  provider: LLMProvider;
  model: string;
  effort?: Effort;
  label: string;
  /** Tool-output cap that fits this provider's request size. Override with TOOL_OUTPUT_MAX_CHARS. */
  maxToolOutputChars: number;
  /** Prompt size (tokens) above which a run compacts its history. Override with COMPACT_AT_TOKENS. */
  compactAtTokens: number;
  /** Cheaper model that reviews "review"-risk tool calls (Phase 8). Override with REVIEWER_MODEL. */
  reviewerModel: string;
};

// Groq's free tier rejects any single request over 8K tokens (TPM limit), and the loop resends the
// whole history each step, so tool outputs must be small. Claude has no such per-request ceiling.
const GROQ_TOOL_OUTPUT_CHARS = 3_000;
const DEFAULT_TOOL_OUTPUT_CHARS = 10_000;
// Groq: well under the 8K-per-request ceiling, leaving room for the next step's output and tool results.
const GROQ_COMPACT_AT_TOKENS = 5_000;
// Claude: far below the context window; long prompts cost money every step even when cached.
const DEFAULT_COMPACT_AT_TOKENS = 100_000;

const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
const GROQ_DEFAULT_MODEL = "openai/gpt-oss-120b";
const CLAUDE_DEFAULT_MODEL = "claude-opus-5-5";
// Reviewers: small and fast. On Groq, gpt-oss-20b also has its own daily request quota.
const GROQ_REVIEWER_MODEL = "openai/gpt-oss-20b";
const CLAUDE_REVIEWER_MODEL = "claude-haiku-5-5";

/**
 * Picks the LLM from env. LLM_PROVIDER = "groq" | "claude" (default: groq if GROQ_API_KEY is set,
 * else claude). LLM_MODEL overrides the model. Keys stay in this process; they never reach the model.
 */
export function providerFromEnv(env: NodeJS.ProcessEnv = process.env): ProviderSetup {
  const fallback = env.LLM_FALLBACK?.trim();
  if (!fallback) return primaryFromEnv(env);
  if (fallback !== "ollama") throw new Error(`Unknown LLM_FALLBACK "${fallback}". Use "ollama" or leave it empty.`);
  // With a fallback, the primary gives up after one retry: waiting a minute on a 429 is worse than
  // answering from the local model, and a spent daily quota never recovers within a run anyway.
  const primary = primaryFromEnv(env, 1);
  const ollamaModel = env.OLLAMA_MODEL || OLLAMA_DEFAULT_MODEL;
  const timeout = Number(env.LLM_TIMEOUT_MS);
  const router = new RouterProvider({
    routes: [
      { name: primary.label.split(" ")[0]!, provider: primary.provider, cheapModel: env.LLM_CHEAP_MODEL || primary.reviewerModel },
      {
        name: "ollama",
        // Ollama ignores the key, but the OpenAI-style header must be present.
        provider: new OpenAICompatProvider({ baseUrl: env.OLLAMA_BASE_URL || OLLAMA_BASE_URL, apiKey: "ollama", maxRetries: 1 }),
        model: ollamaModel,
        modelPrefix: "ollama/",
      },
    ],
    ...(Number.isFinite(timeout) && timeout > 0 ? { timeoutMs: timeout } : {}),
  });
  return { ...primary, provider: router, label: `${primary.label} -> fallback ollama · ${ollamaModel}` };
}

/** "groq" | "claude": the provider providerFromEnv picks, before any fallback. */
export function providerKind(env: NodeJS.ProcessEnv = process.env): "groq" | "claude" {
  const kind = env.LLM_PROVIDER || (env.GROQ_API_KEY ? "groq" : "claude");
  if (kind !== "groq" && kind !== "claude") throw new Error(`Unknown LLM_PROVIDER "${kind}". Use "groq" or "claude".`);
  return kind;
}

/** The env with the provider's key replaced by a user's own key: same provider and settings, their account. */
export function byokEnv(env: NodeJS.ProcessEnv, key: string): NodeJS.ProcessEnv {
  const kind = providerKind(env);
  return { ...env, LLM_PROVIDER: kind, [kind === "groq" ? "GROQ_API_KEY" : "ANTHROPIC_API_KEY"]: key };
}

const OLLAMA_BASE_URL = "http://localhost:11434/v1";
// Small enough for a laptop, and Ollama lists it as tool-capable.
const OLLAMA_DEFAULT_MODEL = "qwen2.5:7b";

function primaryFromEnv(env: NodeJS.ProcessEnv, maxRetries?: number): ProviderSetup {
  const kind = env.LLM_PROVIDER || (env.GROQ_API_KEY ? "groq" : "claude");
  const override = Number(env.TOOL_OUTPUT_MAX_CHARS);
  const outputCap = (fallback: number) => (Number.isFinite(override) && override > 0 ? override : fallback);
  const compactEnv = Number(env.COMPACT_AT_TOKENS);
  const compactAt = (fallback: number) => (Number.isFinite(compactEnv) && compactEnv > 0 ? compactEnv : fallback);

  if (kind === "groq") {
    const apiKey = env.GROQ_API_KEY;
    if (!apiKey) throw new Error("LLM_PROVIDER=groq but GROQ_API_KEY is empty. Add it to .env.");
    const model = env.LLM_MODEL || GROQ_DEFAULT_MODEL;
    return {
      // LLM_BASE_URL points the same OpenAI-compatible client elsewhere (a proxy, or the E2E suite's mock model).
      provider: new OpenAICompatProvider({ baseUrl: env.LLM_BASE_URL || GROQ_BASE_URL, apiKey, ...(maxRetries !== undefined ? { maxRetries } : {}) }),
      model,
      label: `groq · ${model}`,
      maxToolOutputChars: outputCap(GROQ_TOOL_OUTPUT_CHARS),
      compactAtTokens: compactAt(GROQ_COMPACT_AT_TOKENS),
      reviewerModel: env.REVIEWER_MODEL || GROQ_REVIEWER_MODEL,
    };
  }
  if (kind === "claude") {
    const model = env.LLM_MODEL || CLAUDE_DEFAULT_MODEL;
    return {
      // An explicit key (a user's own, via byokEnv) wins; otherwise the SDK resolves credentials itself.
      provider: new ClaudeProvider(undefined, env.ANTHROPIC_API_KEY ? { apiKey: env.ANTHROPIC_API_KEY } : {}),
      model,
      effort: "high",
      label: `claude · ${model}`,
      maxToolOutputChars: outputCap(DEFAULT_TOOL_OUTPUT_CHARS),
      compactAtTokens: compactAt(DEFAULT_COMPACT_AT_TOKENS),
      reviewerModel: env.REVIEWER_MODEL || CLAUDE_REVIEWER_MODEL,
    };
  }
  throw new Error(`Unknown LLM_PROVIDER "${kind}". Use "groq" or "claude".`);
}
