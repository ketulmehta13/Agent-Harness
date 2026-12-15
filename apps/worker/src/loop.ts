import { costUsd, LLMStopError } from "@harness/llm";
import type { Effort, LLMProvider, Usage } from "@harness/llm";
import type { AgentSandbox } from "@harness/sandbox";
import type { Msg, RunEvent, ToolResult } from "@harness/shared";
import {
  addUsage,
  checkSpend,
  DEFAULT_ENVIRONMENT,
  DEFAULT_LIMITS,
  emptyUsage,
  firstMessage,
  systemPrompt,
  tokensIn,
} from "./core/agent-core.js";
import type { LoopLimits } from "./core/agent-core.js";
import { authorize, notRunResult } from "./core/authorize.js";
import { executeToolCall } from "./tools/execute.js";
import { defaultTools, toolMap, toToolSchema } from "./tools/registry.js";
import type { AnyTool } from "./tools/types.js";

export { DEFAULT_LIMITS } from "./core/agent-core.js";
export type { LoopLimits } from "./core/agent-core.js";

export const DEFAULT_MODEL = "claude-opus-5-5";

export type RunLoopInput = {
  runId: string;
  task: string;
  context?: unknown;
  llm: LLMProvider;
  sandbox: AgentSandbox;
  tools?: AnyTool[];
  model?: string;
  effort?: Effort;
  limits?: Partial<LoopLimits>;
  onEvent?: (e: RunEvent) => void;
  /** Per-output cap sent to the model (default and maximum 10,000 chars, rule 6). */
  maxToolOutputChars?: number;
  /** Injectable clock for tests. */
  now?: () => number;
};

export type LoopResult = {
  status: "COMPLETED" | "FAILED";
  finalText?: string;
  error?: string;
  steps: number;
  usage: Usage;
  costUsd: number;
  messages: Msg[];
};

/**
 * The bare, in-process agent loop (Phase 1): call the model, run the tools it asks for, feed results
 * back, repeat until it answers without tool calls or a limit trips. The durable version of the same
 * logic is the Temporal workflow in workflows/agent.ts; both share core/agent-core.ts.
 */
export async function runAgentLoop(input: RunLoopInput): Promise<LoopResult> {
  const limits = { ...DEFAULT_LIMITS, ...input.limits };
  const now = input.now ?? Date.now;
  const emit = input.onEvent ?? (() => {});
  const model = input.model ?? DEFAULT_MODEL;
  const tools = toolMap(input.tools ?? defaultTools);
  const toolSchemas = [...tools.values()].map(toToolSchema);
  // The bare loop has no way to ask a human, so "ask" is treated as "block". Durable runs can ask.
  const policy = { risks: Object.fromEntries([...tools.values()].map((t) => [t.name, t.risk])), blocked: [] };
  const startedAt = now();
  const system = systemPrompt(input.sandbox.describe?.() ?? DEFAULT_ENVIRONMENT);

  const usage = emptyUsage();
  let cost = 0;
  let step = 0;
  const messages: Msg[] = [{ role: "user", content: firstMessage(input.task, input.context, now()) }];

  const finish = (status: LoopResult["status"], extra: { finalText?: string; error?: string }): LoopResult => {
    if (extra.finalText !== undefined) emit({ type: "message", text: extra.finalText });
    if (extra.error !== undefined) emit({ type: "message", text: `Run failed: ${extra.error}` });
    emit({ type: "status", status });
    return { status, ...extra, steps: step, usage, costUsd: cost, messages };
  };

  emit({ type: "status", status: "RUNNING" });

  try {
    while (step < limits.maxSteps) {
      if (now() - startedAt > limits.maxWallMs) {
        return finish("FAILED", { error: `wall time limit (${limits.maxWallMs} ms) exceeded` });
      }
      step++;

      const res = await input.llm.chat({
        system,
        messages,
        tools: toolSchemas,
        model,
        ...(input.effort ? { effort: input.effort } : {}),
      });

      addUsage(usage, res.usage);
      cost += costUsd(res.model, res.usage);
      emit({ type: "usage", tokensIn: tokensIn(usage), tokensOut: usage.outputTokens, costUsd: cost });

      if (res.type === "final") {
        emit({ type: "llm", step, text: res.text });
        messages.push({ role: "assistant", text: res.text, providerData: res.providerData });
        return finish("COMPLETED", { finalText: res.text });
      }

      emit({
        type: "llm",
        step,
        ...(res.text ? { text: res.text } : {}),
        toolCalls: res.calls.map((c) => ({ name: c.name, input: c.input })),
      });
      messages.push({
        role: "assistant",
        ...(res.text ? { text: res.text } : {}),
        toolCalls: res.calls,
        providerData: res.providerData,
      });

      // Spend limits are checked after the call that crossed them, before spending more on tools.
      const overLimit = checkSpend(limits, usage, cost);
      if (overLimit) return finish("FAILED", { error: overLimit });

      // Sequential on purpose: tools share one sandbox, and ordering keeps logs readable.
      const results: ToolResult[] = [];
      for (const call of res.calls) {
        if (authorize(call, policy) !== "allow") {
          const output = notRunResult(call.name, "blocked");
          emit({ type: "tool_result", step, name: call.name, output, durationMs: 0 });
          results.push({ toolCallId: call.id, output, isError: true });
          continue;
        }
        const out = await executeToolCall(
          call,
          tools,
          input.sandbox,
          { runId: input.runId, userId: "local", step, index: step, onStdout: (chunk) => emit({ type: "stdout", step, chunk }) },
          input.maxToolOutputChars,
        );
        emit({ type: "tool_result", step, name: call.name, output: out.output, durationMs: out.durationMs });
        results.push({ toolCallId: call.id, output: out.output, isError: out.isError });
      }
      messages.push({ role: "tool", results });
    }
    return finish("FAILED", { error: `step limit (${limits.maxSteps}) reached without a final answer` });
  } catch (err) {
    const msg = err instanceof LLMStopError ? `${err.reason}: ${err.message}` : errorMessage(err);
    return finish("FAILED", { error: msg });
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
