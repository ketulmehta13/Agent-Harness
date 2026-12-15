import type { AgentSandbox } from "@harness/sandbox";
import type { z } from "zod";

export type Risk = "safe" | "review" | "irreversible";

/** Per-call context the loop hands to a tool. */
export type ToolCtx = {
  runId: string;
  /** Whose run this is: memory tools read and write this user's memory. */
  userId: string;
  step: number;
  /** Live stdout chunks, forwarded as `stdout` RunEvents. */
  onStdout?: (chunk: string) => void;
};

export interface Tool<I> {
  name: string;
  /** Keep under 4,000 characters. */
  description: string;
  schema: z.ZodType<I>;
  /**
   * safe: read-only. review: changes sandbox state. irreversible: needs a human approval
   * before running (see core/authorize.ts).
   */
  risk: Risk;
  // Method syntax (not an arrow property) on purpose: method params are bivariant,
  // so Tool<{ command: string }> fits in a Tool<unknown>[] registry.
  execute(sbx: AgentSandbox, input: I, ctx: ToolCtx): Promise<string>;
}

export type AnyTool = Tool<unknown>;
