// OpenTelemetry tracing for the worker: one span per activity execution (LLM call, tool call, DB write,
// event publish), all spans of one workflow in one trace. Exported over OTLP/HTTP, so the backend is a
// config choice: Jaeger locally (docker compose), Langfuse or any OTLP collector later.
import { createHash } from "node:crypto";
import { ROOT_CONTEXT, SpanStatusCode, trace, TraceFlags } from "@opentelemetry/api";
import type { Attributes, Context, Span, Tracer } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, ConsoleSpanExporter, RandomIdGenerator, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import type { IdGenerator, SpanExporter, SpanProcessor } from "@opentelemetry/sdk-trace";
import type { ActivityInterceptorsFactory } from "@temporalio/worker";

/**
 * Workflows can't carry tracing context (no I/O, deterministic), and each activity may run on another
 * worker process. So the trace is derived instead of propagated: trace id = hash(workflowId), and the
 * root span id = hash("root:" + workflowId). Every process computes the same ids without talking.
 * The root ("run") span is the startRun span; everything else in the workflow is its child.
 */
export const traceIdFor = (workflowId: string) => createHash("sha256").update(workflowId).digest("hex").slice(0, 32);
export const rootSpanIdFor = (workflowId: string) => createHash("sha256").update(`root:${workflowId}`).digest("hex").slice(0, 16);

/** Random ids, except for the one span we create with fixed ids (set just before a synchronous startSpan). */
class DerivedIds implements IdGenerator {
  private readonly random = new RandomIdGenerator();
  next: { traceId: string; spanId: string } | undefined;
  generateTraceId = () => this.next?.traceId ?? this.random.generateTraceId();
  generateSpanId = () => this.next?.spanId ?? this.random.generateSpanId();
}

export type Tracing = { tracer: Tracer; ids: DerivedIds; shutdown: () => Promise<void> };

/**
 * TRACING=otlp: export to OTEL_EXPORTER_OTLP_ENDPOINT (default http://localhost:4318, Jaeger's OTLP port);
 * standard OTEL_EXPORTER_OTLP_HEADERS works too (Langfuse needs a Basic auth header there).
 * TRACING=console: print spans. Anything else (default): off, no overhead.
 */
export function tracingFromEnv(env: NodeJS.ProcessEnv = process.env): Tracing | undefined {
  const mode = env.TRACING?.trim();
  if (mode === "otlp") return createTracing(new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }));
  if (mode === "console") return createTracing(new SimpleSpanProcessor({ exporter: new ConsoleSpanExporter() }));
  return undefined;
}

export function createTracing(processor: SpanProcessor, serviceName = "harness-worker"): Tracing {
  const ids = new DerivedIds();
  const provider = new TracerProvider({ resource: resourceFromAttributes({ "service.name": serviceName }), idGenerator: ids, spanProcessors: [processor] });
  return { tracer: provider.getTracer("agent-harness"), ids, shutdown: () => provider.shutdown() };
}

/** For tests: spans go to the given exporter immediately. */
export const tracingWith = (exporter: SpanExporter) => createTracing(new SimpleSpanProcessor({ exporter }));

const DB_WRITES = new Set(["startRun", "saveStep", "finishRun", "setRunStatus", "requestApproval", "resolveApproval"]);

/** Temporal activity interceptor: wraps every activity in a span. */
export function tracingInterceptor(t: Tracing): ActivityInterceptorsFactory {
  return (ctx) => ({
    inbound: {
      execute: async (input, next) => {
        const info = ctx.info;
        const workflowId = info.workflowExecution?.workflowId;
        const arg = (input.args[0] ?? {}) as Record<string, unknown>;
        const name = spanName(info.activityType, arg);
        const attributes: Attributes = { "temporal.activity": info.activityType, "temporal.attempt": info.attempt, ...inputAttributes(info.activityType, arg) };
        if (workflowId) attributes["harness.workflow_id"] = workflowId;
        if (DB_WRITES.has(info.activityType)) attributes["db.system"] = "postgresql";

        const span = startSpan(t, name, attributes, workflowId, info.activityType === "startRun");
        try {
          const result = await next(input);
          span.setAttributes(resultAttributes(result));
          if ((result as { isError?: unknown } | null)?.isError === true) span.setStatus({ code: SpanStatusCode.ERROR, message: "tool returned an error" });
          return result;
        } catch (err) {
          span.recordException(err instanceof Error ? err : new Error(String(err)));
          span.setStatus({ code: SpanStatusCode.ERROR, message: err instanceof Error ? err.message : String(err) });
          throw err;
        } finally {
          span.end();
        }
      },
    },
  });
}

function startSpan(t: Tracing, name: string, attributes: Attributes, workflowId: string | undefined, isRoot: boolean): Span {
  if (!workflowId) return t.tracer.startSpan(name, { attributes });
  const traceId = traceIdFor(workflowId);
  const rootSpanId = rootSpanIdFor(workflowId);
  if (isRoot) {
    // startSpan is synchronous, so setting and clearing the override around it is race-free.
    t.ids.next = { traceId, spanId: rootSpanId };
    try {
      return t.tracer.startSpan(`run ${name}`, { attributes, root: true });
    } finally {
      t.ids.next = undefined;
    }
  }
  const parent: Context = trace.setSpanContext(ROOT_CONTEXT, { traceId, spanId: rootSpanId, traceFlags: TraceFlags.SAMPLED, isRemote: true });
  return t.tracer.startSpan(name, { attributes }, parent);
}

function spanName(activity: string, arg: Record<string, unknown>): string {
  const call = arg.call as { name?: unknown } | undefined;
  if (activity === "runTool" && typeof call?.name === "string") return `tool ${call.name}`;
  if (activity === "callLLM") return "llm";
  return activity;
}

/**
 * Only identifiers and counts, never contents: prompts, tool inputs/outputs and event payloads can hold
 * user data, untrusted text or secrets in tool output (rule 4), and traces leave the process.
 */
function inputAttributes(activity: string, arg: Record<string, unknown>): Attributes {
  const a: Attributes = {};
  if (typeof arg.runId === "string") a["harness.run_id"] = arg.runId;
  if (typeof arg.step === "number") a["harness.step"] = arg.step;
  if (typeof arg.index === "number") a["harness.step_index"] = arg.index;
  if (activity === "callLLM") {
    if (Array.isArray(arg.messages)) a["llm.messages"] = arg.messages.length;
    if (Array.isArray(arg.tools)) a["llm.tools_offered"] = arg.tools.length;
  }
  if (activity === "saveStep" && typeof arg.kind === "string") a["harness.step_kind"] = arg.kind;
  if (activity === "finishRun" && typeof arg.status === "string") a["harness.status"] = arg.status;
  // The run's total cost (every model call, helpers included) on its last span; per-call cost is llm.cost_usd.
  if (activity === "finishRun" && typeof arg.costUsd === "number") a["harness.run_cost_usd"] = arg.costUsd;
  if (activity === "publishEvent") {
    const type = (arg.event as { type?: unknown } | undefined)?.type;
    if (typeof type === "string") a["harness.event"] = type;
  }
  return a;
}

function resultAttributes(result: unknown): Attributes {
  if (!result || typeof result !== "object") return {};
  const r = result as { model?: unknown; usage?: Record<string, unknown>; costUsd?: unknown; switches?: unknown; durationMs?: unknown; isError?: unknown };
  const a: Attributes = {};
  if (typeof r.model === "string") a["llm.model"] = r.model;
  const u = r.usage;
  if (u && typeof u === "object") {
    for (const [k, attr] of [["inputTokens", "llm.tokens.input"], ["outputTokens", "llm.tokens.output"], ["cacheReadTokens", "llm.tokens.cache_read"], ["cacheWriteTokens", "llm.tokens.cache_write"]] as const) {
      if (typeof u[k] === "number") a[attr] = u[k];
    }
  }
  if (typeof r.costUsd === "number") a["llm.cost_usd"] = r.costUsd;
  if (Array.isArray(r.switches) && r.switches.length) a["llm.model_switches"] = r.switches.length;
  if (typeof r.durationMs === "number") a["tool.duration_ms"] = r.durationMs;
  if (typeof r.isError === "boolean") a["tool.is_error"] = r.isError;
  return a;
}
