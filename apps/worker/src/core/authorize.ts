// Decides whether a tool call may run. Pure and deterministic: it runs inside workflow code.
import type { ToolCall } from "@harness/shared";
import type { Risk } from "../tools/types.js";

/** "review": ask the reviewer model first (the workflow runs it as an activity; this stays pure). */
export type Decision = "allow" | "ask" | "block" | "review";

/** Plain data (no tool implementations), so the workflow can get it from an activity result. */
export type ToolPolicy = {
  risks: Record<string, Risk>;
  /** Tool names refused outright for this run (env BLOCKED_TOOLS). */
  blocked: string[];
  /** Send "review"-risk calls to the reviewer model (env REVIEWER, default on). Absent = off. */
  review?: boolean;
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
  if (risk === "review" && policy.review) return "review";
  return "allow";
}

/** The tool result the model sees when a call did not run. Phrased so it doesn't retry or work around it. */
export type NotRunReason = "blocked" | "rejected" | "timed_out" | "reviewer" | "once_per_routine" | "stopped";

export function notRunResult(name: string, reason: NotRunReason, detail?: string): string {
  const why = {
    blocked: "it is blocked by policy for this run",
    rejected: "a human reviewer rejected it",
    timed_out: "no human approved it in time",
    reviewer: `the safety reviewer blocked it${detail ? ` (${detail})` : ""}`,
    once_per_routine: "a scheduled routine sends at most one message and it was already sent",
    stopped: "the run was stopped",
  }[reason];
  return `Not run: ${name} was not executed because ${why}. Do not retry it or achieve the same effect another way. Continue without it, or finish and explain what is left to do.`;
}

/**
 * Added to the next user message after a call was not run. Loosens nothing: every new call still
 * goes through the policy, the reviewer and approvals; it only stops the model refusing on its own.
 */
export const SKIPS_ARE_PAST =
  "(Harness note: tool calls that were not run earlier applied only to those calls. Treat this message as a new request and attempt what it asks; every new tool call is checked again.)";

function commandOf(input: unknown): string {
  return typeof input === "object" && input !== null && typeof (input as { command?: unknown }).command === "string"
    ? (input as { command: string }).command
    : "";
}
