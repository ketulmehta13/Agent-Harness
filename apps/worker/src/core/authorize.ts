// Decides whether a tool call may run. Pure and deterministic: it runs inside workflow code.
import type { ToolCall } from "@harness/shared";
import type { Risk } from "../tools/types.js";

export type Decision = "allow" | "ask" | "block";

/** Plain data (no tool implementations), so the workflow can get it from an activity result. */
export type ToolPolicy = {
  risks: Record<string, Risk>;
  /** Tool names refused outright for this run (env BLOCKED_TOOLS). */
  blocked: string[];
};

// Catches the honest attempt to push via bash instead of git_push. Not a security boundary (a model
// could obfuscate it); the real boundary is the sandbox network allowlist and keeping credentials out.
const BASH_GIT_PUSH = /\bgit\b[^|;&\n]*\bpush\b/;

export function authorize(call: ToolCall, policy: ToolPolicy): Decision {
  if (policy.blocked.includes(call.name)) return "block";
  const risk = policy.risks[call.name];
  // Unknown tool: nothing can run, and runTool answers with the list of real tools, which helps the model.
  if (risk === undefined) return "allow";
  if (risk === "irreversible") return "ask";
  if (call.name === "bash" && BASH_GIT_PUSH.test(commandOf(call.input))) return "ask";
  return "allow";
}

/** The tool result the model sees when a call did not run. Phrased so it doesn't retry or work around it. */
export function notRunResult(name: string, reason: "blocked" | "rejected" | "timed_out"): string {
  const why = {
    blocked: "it is blocked by policy for this run",
    rejected: "a human reviewer rejected it",
    timed_out: "no human approved it in time",
  }[reason];
  return `Not run: ${name} was not executed because ${why}. Do not retry it or achieve the same effect another way. Continue without it, or finish and explain what is left to do.`;
}

function commandOf(input: unknown): string {
  return typeof input === "object" && input !== null && typeof (input as { command?: unknown }).command === "string"
    ? (input as { command: string }).command
    : "";
}
