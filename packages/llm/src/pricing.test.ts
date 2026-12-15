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
