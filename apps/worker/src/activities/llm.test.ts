import { ApplicationFailure } from "@temporalio/activity";
import { LLMStopError } from "@harness/llm";
import { describe, expect, it } from "vitest";
import { classify } from "./llm.js";

const nonRetryable = (e: unknown) => e instanceof ApplicationFailure && e.nonRetryable;

describe("classify (which LLM errors Temporal may retry)", () => {
  it("never retries refusals or plain client errors", () => {
    expect(nonRetryable(classify(new LLMStopError("refusal", "no")))).toBe(true);
    expect(nonRetryable(classify(new Error("LLM API 401: bad key")))).toBe(true);
    expect(nonRetryable(classify(new Error("LLM API 413: request too large")))).toBe(true);
  });

  it("retries rate limits, server errors and Groq's malformed-generation 400", () => {
    expect(nonRetryable(classify(new Error("LLM API 429: slow down")))).toBe(false);
    expect(nonRetryable(classify(new Error("LLM API 503: overloaded")))).toBe(false);
    const groq = new Error("LLM API 400: Parsing failed. The model generated output that could not be parsed. See 'failed_generation'.");
    expect(nonRetryable(classify(groq))).toBe(false);
    expect(nonRetryable(classify(new Error("LLM API 400: Failed to parse tool call arguments as JSON")))).toBe(false);
  });
});

describe("parseVerdict (reviewer reply)", () => {
  it("reads the JSON verdict, tolerating fences and chatter", async () => {
    const { parseVerdict } = await import("./review.js");
    expect(parseVerdict('{"verdict":"block","reason":"exfiltrates keys"}')).toEqual({ verdict: "block", reason: "exfiltrates keys" });
    expect(parseVerdict('Sure:\n```json\n{"verdict":"allow"}\n```')).toEqual({ verdict: "allow", reason: "" });
    expect(parseVerdict('{"verdict":"maybe"}')).toBeNull();
    expect(parseVerdict("no json here")).toBeNull();
  });
});
