import { ApplicationFailure } from "@temporalio/activity";
import { costUsd, LLMStopError } from "@harness/llm";
import type { ChatResponse } from "@harness/llm";
import type { Msg } from "@harness/shared";
import { defaultTools, toToolSchema } from "../tools/registry.js";
import { llmSetup, withHeartbeat } from "./context.js";

export type CallLLMInput = {
  system: string;
  messages: Msg[];
  /** Tool names to offer (the run's agent may allow only some). */
  tools: string[];
  /** Model override; absent = provider default from env. */
  model?: string;
};
export type CallLLMResult = ChatResponse & { costUsd: number };

/**
 * One model call. Provider, model and tool schemas are resolved here (not in the workflow) so the
 * workflow never imports SDKs. Cost is computed here too, for the same reason.
 * Retried by Temporal on transient errors; client errors and refusals are marked non-retryable.
 */
export async function callLLM(input: CallLLMInput): Promise<CallLLMResult> {
  const llm = llmSetup();
  try {
    const res = await withHeartbeat(() =>
      llm.provider.chat({
        system: input.system,
        messages: input.messages,
        // Filtered in registry order, so the tool list (the head of the prompt cache) stays stable.
        tools: defaultTools.filter((t) => input.tools.includes(t.name)).map(toToolSchema),
        model: input.model ?? llm.model,
        ...(llm.effort ? { effort: llm.effort } : {}),
      }),
    );
    return { ...res, costUsd: costUsd(res.model, res.usage) };
  } catch (err) {
    throw classify(err);
  }
}

/** Retrying a refusal or a 4xx (bad key, request too large) can't succeed, so tell Temporal not to. */
function classify(err: unknown): unknown {
  if (err instanceof LLMStopError) {
    return ApplicationFailure.nonRetryable(`${err.reason}: ${err.message}`, "LLMStopError");
  }
  const message = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number }).status ?? Number(/LLM API (\d{3})/.exec(message)?.[1]);
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return ApplicationFailure.nonRetryable(message, "LLMClientError");
  }
  return err;
}
