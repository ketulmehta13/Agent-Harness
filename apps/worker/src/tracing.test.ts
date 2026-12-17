import { SpanStatusCode } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import type { ActivityExecuteInput } from "@temporalio/worker";
import { describe, expect, it } from "vitest";
import { tracingFromEnv, tracingInterceptor, tracingWith } from "./tracing.js";

const SECRET = "SENTINEL-sk-live-do-not-trace";

/** Runs one activity through the interceptor the way the Temporal worker would. */
async function execute(activityType: string, args: unknown[], next: (i: ActivityExecuteInput) => Promise<unknown>) {
  const exporter = new InMemorySpanExporter();
  const factory = tracingInterceptor(tracingWith(exporter));
  const ctx = { info: { activityType, attempt: 2, workflowExecution: { workflowId: "wf-1", runId: "r-1" } } } as never;
  const inbound = factory(ctx).inbound!;
  const outcome = await inbound.execute!({ args, headers: {} }, next).then(
    (v) => ({ ok: true as const, v }),
    (e: unknown) => ({ ok: false as const, e }),
  );
  return { outcome, span: exporter.getFinishedSpans()[0]! };
}

describe("tracing interceptor", () => {
  it("records a thrown activity error on the span and rethrows it unchanged", async () => {
    const boom = new Error("LLM API 503: down");
    const { outcome, span } = await execute("callLLM", [{ messages: [], tools: [] }], async () => {
      throw boom;
    });
    expect(outcome).toEqual({ ok: false, e: boom });
    expect(span.status).toEqual({ code: SpanStatusCode.ERROR, message: "LLM API 503: down" });
    expect(span.events.map((e) => e.name)).toContain("exception");
    expect(span.attributes).toMatchObject({ "temporal.activity": "callLLM", "temporal.attempt": 2 });
  });

  it("marks a tool that returned an error, with its latency", async () => {
    const { span } = await execute("runTool", [{ runId: "run-1", step: 3, index: 7, call: { name: "bash", input: {} } }], async () => ({
      output: "exit 1",
      isError: true,
      durationMs: 42,
    }));
    expect(span.name).toBe("tool bash");
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.attributes).toMatchObject({ "harness.run_id": "run-1", "harness.step": 3, "harness.step_index": 7, "tool.duration_ms": 42, "tool.is_error": true });
  });

  it("never puts contents in a span: prompts, tool input/output and results stay out (rule 4)", async () => {
    const llm = await execute("callLLM", [{ system: SECRET, messages: [{ role: "user", content: SECRET }], tools: ["bash"] }], async () => ({
      type: "final",
      text: SECRET,
      model: "m",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costUsd: 0,
    }));
    const tool = await execute("runTool", [{ runId: "r", step: 1, index: 1, call: { name: "bash", input: { command: `echo ${SECRET}` } } }], async () => ({
      output: SECRET,
      isError: false,
      durationMs: 1,
    }));
    const event = await execute("publishEvent", [{ workflowId: "wf-1", event: { type: "user_message", text: SECRET } }], async () => undefined);
    for (const { span } of [llm, tool, event]) {
      expect(JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, status: span.status })).not.toContain(SECRET);
    }
    expect(event.span.attributes["harness.event"]).toBe("user_message");
  });

  it("is off unless TRACING is otlp or console", () => {
    expect(tracingFromEnv({})).toBeUndefined();
    expect(tracingFromEnv({ TRACING: "off" })).toBeUndefined();
    expect(tracingFromEnv({ TRACING: "console" })).toBeDefined();
  });
});
