import type { AgentSandbox } from "@harness/sandbox";
import { scrubSecrets, type ToolCall } from "@harness/shared";
import { z } from "zod";
import { truncateForModel } from "../lib/truncate.js";
import { toToolSchema } from "./schema.js";
import type { AnyTool, ToolCtx } from "./types.js";

export type ToolOutcome = { output: string; isError: boolean; durationMs: number };

/**
 * Look up, validate, run and truncate one tool call. Any failure becomes an error result the model
 * can read, never an exception: the model always gets an answer for every tool_use.
 * Used by the Phase 1 loop and by the runTool activity.
 */
export async function executeToolCall(
  call: ToolCall,
  tools: Map<string, AnyTool>,
  sandbox: AgentSandbox,
  ctx: ToolCtx,
  maxOutputChars?: number,
): Promise<ToolOutcome> {
  const started = Date.now();
  let output: string;
  let isError = false;
  // Values of this call's secrets: scrubbed from everything it returns (model context, Step row, events).
  let secretValues: Record<string, string> = {};

  const tool = tools.get(call.name);
  if (!tool) {
    output = `Unknown tool "${call.name}". Available: ${[...tools.keys()].join(", ")}.`;
    isError = true;
  } else {
    // Re-validate even with strict tool schemas: zod is the source of truth, the model is untrusted.
    const parsed = tool.schema.safeParse(call.input);
    if (!parsed.success) {
      // The prompt lists tools by name only, so a model that skipped get_tool_details guesses
      // parameter names. Showing the schema here lets it fix the call in one step.
      output = `Invalid input for ${call.name}:\n${z.prettifyError(parsed.error)}\nExpected input (JSON Schema): ${JSON.stringify(toToolSchema(tool).inputSchema)}`;
      isError = true;
    } else {
      try {
        const names = tool.secretNames?.(parsed.data) ?? [];
        if (names.length) {
          if (!ctx.secrets) throw new Error("this run has no workspace secrets");
          secretValues = await ctx.secrets.load(names);
        }
        // No live stdout while secrets are in play: a value split across two chunks would slip past per-chunk
        // scrubbing. The whole (scrubbed) output still arrives with the tool result.
        const { onStdout: _noLiveOutput, ...quiet } = ctx;
        const callCtx: ToolCtx = names.length ? { ...quiet, env: secretValues } : ctx;
        output = await tool.execute(sandbox, parsed.data, callCtx);
      } catch (err) {
        output = `Tool ${call.name} failed: ${err instanceof Error ? err.message : String(err)}`;
        isError = true;
      }
    }
  }

  output = scrubSecrets(output, secretValues);
  output = await truncateForModel(sandbox, output, `${ctx.runId}-${ctx.step}-${call.id}`, maxOutputChars);
  return { output, isError, durationMs: Date.now() - started };
}
