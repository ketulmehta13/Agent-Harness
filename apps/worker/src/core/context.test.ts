import type { Msg } from "@harness/shared";
import { describe, expect, it } from "vitest";
import { buildContext, cacheHitRate, estimateTokens, renderTranscript, splitForCompaction, stamp } from "./context.js";

const call = (n: number): Msg => ({
  role: "assistant",
  text: `step ${n}`,
  toolCalls: [{ id: `c${n}`, name: "bash", input: { command: `echo ${n}` } }],
  providerData: [{ type: "thinking", n }],
});
const result = (n: number): Msg => ({ role: "tool", results: [{ toolCallId: `c${n}`, output: `out ${n}`, isError: false }] });
const user = (text: string): Msg => ({ role: "user", content: text });

describe("buildContext", () => {
  it("puts the first message first and appends history unchanged", () => {
    const history = [call(1), result(1)];
    const msgs = buildContext({ first: "Task:\nx", history });
    expect(msgs).toEqual([user("Task:\nx"), ...history]);
  });

  it("adds the summary (with the user's words verbatim and its own time) after the first message", () => {
    const [head] = buildContext({
      first: "Task:\nx",
      summary: { text: "did a, b", userMessages: ["use python 3.12"], atMs: Date.UTC(2026, 11, 15), count: 1 },
      history: [],
    });
    const text = (head as { content: string }).content;
    expect(text.startsWith("Task:\nx\n\n")).toBe(true);
    expect(text).toContain("<summary>\ndid a, b\n</summary>");
    expect(text).toContain("1. use python 3.12");
    expect(text.endsWith("Current time: 2026-12-15T00:00:00.000Z")).toBe(true);
  });

  it("stamps a message with its creation time", () => {
    expect(stamp("hi", 0)).toBe("hi\n\nCurrent time: 1970-01-01T00:00:00.000Z");
  });
});

describe("splitForCompaction", () => {
  it("keeps the last two exchanges and never splits a call from its result", () => {
    const history = [call(1), result(1), user("note"), call(2), result(2), call(3), result(3)];
    const split = splitForCompaction(history)!;
    expect(split.older).toEqual([call(1), result(1), user("note")]);
    expect(split.kept.map((m) => m.role)).toEqual(["assistant", "tool", "assistant", "tool"]);
    // Provider-specific replay data is dropped from kept messages: it was bound to the old prefix.
    expect(split.kept[0]).not.toHaveProperty("providerData");
    expect(split.kept[0]).toMatchObject({ text: "step 2" });
  });

  it("returns null when there is too little history", () => {
    expect(splitForCompaction([call(1), result(1), call(2), result(2)])).toBeNull();
  });
});

describe("token and cache accounting", () => {
  it("estimates ~4 chars per token", () => {
    expect(estimateTokens([user("x".repeat(400))])).toBe(100);
  });

  it("computes the cache hit rate over all prompt tokens", () => {
    expect(cacheHitRate({ inputTokens: 10, cacheReadTokens: 80, cacheWriteTokens: 10, outputTokens: 5 })).toBe(0.8);
    expect(cacheHitRate({ inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 })).toBe(0);
  });
});

describe("renderTranscript", () => {
  it("wraps history as untrusted and clips long outputs", () => {
    const long: Msg = { role: "tool", results: [{ toolCallId: "c1", output: "y".repeat(5_000), isError: false }] };
    const text = renderTranscript([call(1), long]);
    expect(text).toMatch(/^<untrusted_content source="agent-history">/);
    expect(text).toContain("-> bash");
    expect(text).toContain("chars clipped");
    expect(text.length).toBeLessThan(2_000);
  });
});
