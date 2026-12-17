import type { Usage } from "./provider.js";

/** USD per million tokens. Source: Anthropic pricing as of 2026-11. Cache write = 5-minute TTL (1.25x input). */
type Price = { input: number; output: number; cacheRead: number; cacheWrite: number };

const PRICES: Record<string, Price> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  // Groq free tier: no charge (rate-limited instead). Paid Groq plans would need real prices here.
  "openai/gpt-oss-120b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  "openai/gpt-oss-20b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

export function hasPrice(model: string): boolean {
  return model in PRICES || model.startsWith("ollama/");
}

/**
 * Cost of one call. `inputTokens` from the API already excludes cached tokens,
 * so the four buckets add up without double counting.
 * Unknown models are priced at the most expensive known rate, so cost limits stay conservative.
 */
export function costUsd(model: string, u: Usage): number {
  // Local models (the router reports them as "ollama/<model>") run on your own machine: free.
  if (model.startsWith("ollama/")) return 0;
  const p = PRICES[model] ?? { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 };
  return (
    (u.inputTokens * p.input +
      u.outputTokens * p.output +
      u.cacheReadTokens * p.cacheRead +
      u.cacheWriteTokens * p.cacheWrite) /
    1_000_000
  );
}
