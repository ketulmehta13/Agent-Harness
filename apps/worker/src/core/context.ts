// Context engineering: what the model sees each step, in a cache-friendly order (harness rule 9).
// Pure and deterministic: bundled into workflow code (rule 1).
//
// Prompt layout, most stable first, so each call can reuse the provider's cached prefix:
//   tools (name-only stubs, fixed order) -> system prompt (no dates, no ids)
//   -> first user message: task + context + start time [+ summary of compacted steps]
//   -> history, append-only -> newest message (each user message carries its creation time)
// A time stamp is written once, when its message is created, and never rewritten, so history the
// provider has already cached stays byte-identical. Only the newest message adds new bytes.
import type { Usage } from "@harness/llm";
import type { Msg } from "@harness/shared";
import { wrapUntrusted } from "../lib/untrusted.js";

export type Summary = {
  /** Model-written summary of every compacted step so far (each compaction folds in the previous one). */
  text: string;
  /** User messages from compacted history, kept verbatim: the user's words are never paraphrased. */
  userMessages: string[];
  /** When the compaction ran (workflow clock); rendered as the summary's time stamp. */
  atMs: number;
  /** How many compactions this run has had. */
  count: number;
};

/** A run's conversation, as carried through continueAsNew. */
export type Transcript = {
  /** The run's first user message (task, context, start time); byte-identical for the whole run. */
  first: string;
  summary?: Summary;
  /** Messages after the first one. Append-only between compactions. */
  history: Msg[];
};

export const timeNote = (nowMs: number) => `Current time: ${new Date(nowMs).toISOString()}`;

/** Adds the time to a message as it's created. */
export const stamp = (text: string, nowMs: number) => `${text}\n\n${timeNote(nowMs)}`;

/** The messages for one model call. Tools and system go alongside, unchanged across the run. */
export function buildContext(t: Transcript): Msg[] {
  const head = t.summary ? `${t.first}\n\n${summaryBlock(t.summary)}` : t.first;
  return [{ role: "user", content: head }, ...t.history];
}

function summaryBlock(s: Summary): string {
  const parts = [
    `Earlier steps of this run were compacted to stay within the context budget (compaction ${s.count}). Summary of the work so far, written by the harness:`,
    `<summary>\n${s.text}\n</summary>`,
  ];
  if (s.userMessages.length > 0) {
    parts.push(`Messages the user sent during those steps (verbatim):\n${s.userMessages.map((m, i) => `${i + 1}. ${m}`).join("\n")}`);
  }
  parts.push("Continue the task from where the summary leaves off; the messages below are the most recent steps.");
  return stamp(parts.join("\n\n"), s.atMs);
}

/**
 * Picks what to compact: everything before the last `keepExchanges` assistant turns. The cut is
 * always at an assistant message, so a tool call is never separated from its result.
 * Returns null when there is too little to be worth compacting.
 */
export function splitForCompaction(history: Msg[], keepExchanges = 2): { older: Msg[]; kept: Msg[] } | null {
  const turns = history.flatMap((m, i) => (m.role === "assistant" ? [i] : []));
  if (turns.length <= keepExchanges) return null;
  const cut = turns[turns.length - keepExchanges]!;
  if (cut < 2) return null;
  return {
    older: history.slice(0, cut),
    // Raw provider content (Claude thinking blocks) is tied to the exact conversation that produced
    // it; after compaction the prefix differs, so replay the provider-neutral form instead.
    kept: history.slice(cut).map((m) => (m.role === "assistant" ? withoutProviderData(m) : m)),
  };
}

function withoutProviderData(m: Extract<Msg, { role: "assistant" }>): Msg {
  const { providerData: _dropped, ...rest } = m;
  return rest;
}

/** User messages in a slice of history, verbatim. */
export const userMessages = (msgs: Msg[]) => msgs.flatMap((m) => (m.role === "user" ? [m.content] : []));

/** Rough token count (~4 chars per token): only used to estimate what was added since the last call. */
export function estimateTokens(msgs: Msg[]): number {
  let chars = 0;
  for (const m of msgs) {
    if (m.role === "user") chars += m.content.length;
    else if (m.role === "assistant") chars += (m.text?.length ?? 0) + JSON.stringify(m.toolCalls ?? []).length;
    else for (const r of m.results) chars += r.output.length + 20;
  }
  return Math.ceil(chars / 4);
}

/** Prompt size of one call as the provider counted it (cached and uncached input). */
export const promptTokens = (u: Usage) => u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;

/** Share of prompt tokens served from the provider's cache (0 when nothing was sent). */
export function cacheHitRate(u: Usage): number {
  const total = promptTokens(u);
  return total > 0 ? u.cacheReadTokens / total : 0;
}

/**
 * History as plain text for the summarizer. Tool output and file contents are untrusted (rule 5),
 * so the whole transcript is wrapped; long outputs are clipped to keep the request small.
 */
export function renderTranscript(msgs: Msg[], maxOutputChars = 1_200, maxTotalChars = 12_000): string {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}… [${s.length - n} chars clipped]` : s);
  const lines = msgs.map((m) => {
    if (m.role === "user") return `USER: ${clip(m.content, maxOutputChars)}`;
    if (m.role === "assistant") {
      const calls = (m.toolCalls ?? []).map((c) => `  -> ${c.name} ${clip(JSON.stringify(c.input), 400)}`);
      return [`ASSISTANT: ${m.text ?? ""}`, ...calls].join("\n");
    }
    return m.results.map((r) => `TOOL RESULT${r.isError ? " (error)" : ""}: ${clip(r.output, maxOutputChars)}`).join("\n");
  });
  let text = lines.join("\n\n");
  // Keep the end (most recent work) when the whole transcript is still too long.
  if (text.length > maxTotalChars) text = `[earlier part clipped]\n${text.slice(-maxTotalChars)}`;
  return wrapUntrusted("agent-history", text);
}
