import type { AgentSandbox } from "@harness/sandbox";
import type { RunEvent } from "@harness/shared";
import type { z } from "zod";

export type Risk = "safe" | "review" | "irreversible";

/** Per-call context the loop hands to a tool. */
export type ToolCtx = {
  runId: string;
  /** Whose run this is: memory tools read and write this user's memory. */
  userId: string;
  step: number;
  /** This call's Step-row index: the idempotency key for tools with side effects outside the sandbox. */
  index: number;
  /** Publishes a RunEvent for this run (best-effort). */
  emit?: (event: RunEvent) => void;
  /** Live stdout chunks, forwarded as `stdout` RunEvents. */
  onStdout?: (chunk: string) => void;
  /** The run's workspace secrets (feature 17). Absent = this run has none (no workspace, or a test). */
  secrets?: SecretAccess;
  /**
   * Values of the secrets this call declared (Tool.secretNames), set by executeToolCall just for this call.
   * Tools pass them as ExecOptions.env and nowhere else.
   */
  env?: Record<string, string>;
};

export type SecretAccess = {
  names(): Promise<string[]>;
  /** Decrypts the named secrets; throws (with the missing names) if any isn't set. */
  load(names: string[]): Promise<Record<string, string>>;
};

export interface Tool<I> {
  name: string;
  /** Keep under 4,000 characters. */
  description: string;
  schema: z.ZodType<I>;
  /** JSON Schema shown to the model instead of one derived from `schema` (connector tools bring their own). */
  inputJsonSchema?: Record<string, unknown>;
  /**
   * safe: read-only. review: changes sandbox state. irreversible: needs a human approval
   * before running (see core/authorize.ts).
   */
  risk: Risk;
  /**
   * Workspace secrets this call needs (feature 17): their values arrive in ctx.env for this call only, and
   * are scrubbed from its output. Most tools need none.
   */
  secretNames?(input: I): string[];
  // Method syntax (not an arrow property) on purpose: method params are bivariant,
  // so Tool<{ command: string }> fits in a Tool<unknown>[] registry.
  execute(sbx: AgentSandbox, input: I, ctx: ToolCtx): Promise<string>;
}

export type AnyTool = Tool<unknown>;
