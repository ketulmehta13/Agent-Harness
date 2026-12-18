// Fork: rebuild the model's history from a run's saved Step rows, up to a fork point. Pure.
import type { Msg, ToolCall, ToolResult } from "@harness/shared";

export type StepLike = { index: number; kind: "llm" | "tool"; name: string | null; input: unknown; output: unknown };

/** The harness's own model calls; not part of the agent's conversation. */
export const isHousekeeping = (name: string | null) => !!name && (name.startsWith("compaction:") || name.startsWith("memory_pass:"));

/**
 * Agent model steps become assistant messages; the tool rows after each one become its tool results.
 * A call with no saved result (the run stopped mid-batch) gets a "not run" result, so every tool call
 * the model sees has an answer, as the providers require. Summaries from compaction are skipped: the
 * full history is rebuilt instead.
 */
export function historyFromSteps(steps: StepLike[]): { history: Msg[]; step: number } {
  const history: Msg[] = [];
  let step = 0;
  let pending: { calls: ToolCall[]; results: ToolResult[] } | null = null;
  const flush = () => {
    if (!pending) return;
    const got = new Set(pending.results.map((r) => r.toolCallId));
    const missing = pending.calls.filter((c) => !got.has(c.id)).map((c) => ({ toolCallId: c.id, output: `Not run: ${c.name} was interrupted before it finished.`, isError: true }));
    history.push({ role: "tool", results: [...pending.results, ...missing] });
    pending = null;
  };
  for (const s of [...steps].sort((a, b) => a.index - b.index)) {
    if (s.kind === "llm") {
      if (isHousekeeping(s.name)) continue;
      flush();
      step++;
      const out = (s.output ?? {}) as { text?: string | null; calls?: ToolCall[] };
      const calls = out.calls ?? [];
      history.push({ role: "assistant", ...(out.text ? { text: out.text } : {}), ...(calls.length ? { toolCalls: calls } : {}) });
      if (calls.length) pending = { calls, results: [] };
      continue;
    }
    const callId = (s.input as { id?: string } | null)?.id;
    const out = (s.output ?? {}) as { output?: string; isError?: boolean };
    // A tool row with no matching call (shouldn't happen) is dropped rather than breaking the history.
    if (!pending || !callId || !pending.calls.some((c) => c.id === callId)) continue;
    pending.results.push({ toolCallId: callId, output: out.output ?? "", isError: out.isError ?? false });
  }
  flush();
  return { history, step };
}

export function forkNote(atStep: number, restored: boolean): string {
  return [
    `This run is a fork of an earlier run and continues at step ${atStep}: the steps above were copied from it.`,
    restored
      ? "The sandbox was restored from a snapshot taken during those steps; anything done after that snapshot may be missing, so check before relying on it."
      : "The sandbox is new: files and installs from the earlier steps are not there. Recreate what you need.",
  ].join(" ");
}
