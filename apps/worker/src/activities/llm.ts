import { ApplicationFailure } from "@temporalio/activity";
import { costUsd, LLMStopError } from "@harness/llm";
import type { ChatResponse } from "@harness/llm";
import type { Msg } from "@harness/shared";
import type { McpToolDef } from "../tools/mcp-types.js";
import { offeredToolSchemas } from "../tools/registry.js";
import { llmForRun, withHeartbeat } from "./context.js";
import { recordCost } from "./costs.js";

export type CallLLMInput = {
  system: string;
  messages: Msg[];
  /** Tool names to offer (the run's agent may allow only some). */
  tools: string[];
  /** Model override; absent = provider default from env. */
  model?: string;
  /** Connector tools (name + description; offered as name-only stubs like the rest). */
  mcpTools?: Pick<McpToolDef, "name" | "description">[];
  /** The run this call belongs to: its cost goes in the ledger (absent = not recorded). */
  runId?: string;
};
export type CallLLMResult = ChatResponse & { costUsd: number };

/**
 * One model call. Provider, model and tool schemas are resolved here (not in the workflow) so the
 * workflow never imports SDKs. Cost is computed here too, for the same reason.
 * Retried by Temporal on transient errors; client errors and refusals are marked non-retryable.
 */
export async function callLLM(input: CallLLMInput): Promise<CallLLMResult> {
  try {
    const llm = await llmForRun(input.runId);
    const res = await withHeartbeat(() =>
      llm.provider.chat({
        system: input.system,
        messages: input.messages,
        // Names only (plus get_tool_details), in registry order: a small, stable head of the prompt cache.
        tools: offeredToolSchemas(input.tools, input.mcpTools),
        model: input.model ?? llm.model,
        ...(llm.effort ? { effort: llm.effort } : {}),
      }),
    );
    // res.model is the model that answered: after a router fallback that's the fallback, priced as such.
    const cost = costUsd(res.model, res.usage);
    await recordCost({ runId: input.runId, kind: "llm", model: res.model, usage: res.usage, costUsd: cost, byok: llm.byok });
    return { ...res, costUsd: cost };
  } catch (err) {
    throw classify(err);
  }
}

/** Retrying a refusal or a 4xx (bad key, request too large) can't succeed, so tell Temporal not to. */
export function classify(err: unknown): unknown {
  if (err instanceof LLMStopError) {
    return ApplicationFailure.nonRetryable(`${err.reason}: ${err.message}`, "LLMStopError");
  }
  const message = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number }).status ?? Number(/LLM API (\d{3})/.exec(message)?.[1]);
  // Groq returns 400 "failed_generation" when the model emitted a malformed tool call: the request
  // was fine and a fresh sample usually parses, so that one 400 is worth retrying.
  const badSample = status === 400 && /failed_generation|Parsing failed|Failed to parse tool call/.test(message);
  if (status >= 400 && status < 500 && status !== 408 && status !== 429 && !badSample) {
    return ApplicationFailure.nonRetryable(message, "LLMClientError");
  }
  return err;
}
