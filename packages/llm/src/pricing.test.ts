import { describe, expect, it } from "vitest";
import { costUsd, hasPrice } from "./pricing.js";

describe("costUsd", () => {
  it("prices all four token buckets", () => {
    const usd = costUsd("claude-opus-5-5", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 1_000_000,
    });
    expect(usd).toBeCloseTo(4 + 20 + 0.2 + 5);
  });

  it("prices unknown models conservatively", () => {
    expect(hasPrice("claude-made-up")).toBe(false);
    const u = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    expect(costUsd("claude-made-up", u)).toBeGreaterThanOrEqual(costUsd("claude-opus-5-5", u));
  });
});

describe("costUsd per model", () => {
  const u = { inputTokens: 1_234, outputTokens: 567, cacheReadTokens: 10_000, cacheWriteTokens: 2_000 };

  it("a realistic call adds the buckets at the model's own rates", () => {
    // claude-sonnet-5-5: $2 in, $10 out, $0.10 cache read, $2.50 cache write per million tokens.
    expect(costUsd("claude-sonnet-5-5", u)).toBeCloseTo((1_234 * 2 + 567 * 10 + 10_000 * 0.1 + 2_000 * 2.5) / 1e6, 10);
  });

  it("the Groq free tier and local Ollama fallback cost nothing", () => {
    expect(costUsd("openai/gpt-oss-20b", u)).toBe(0);
    expect(costUsd("ollama/llama3.2", u)).toBe(0);
    expect(hasPrice("ollama/qwen2.5:7b")).toBe(true);
  });

  it("no tokens, no cost", () => {
    expect(costUsd("claude-opus-5-5", { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(0);
  });
});
