// The run timeline: saved steps (GET /runs/:id) plus live events (SSE) that the saved steps don't
// cover yet. Pure, so it's unit-tested; the page refetches steps on events, and live items for a
// step disappear once that step is saved.
import type { RunEvent } from "@harness/shared";
import type { StepRow } from "./api";

// costUsd: the model cost of the step, shown once per step (on its thought, or on its first tool call
// when the model only called tools).
export type ToolItem = { kind: "tool"; key: string; step: number; name: string; input: unknown; output?: string; isError?: boolean; durationMs?: number; costUsd?: number };
export type TimelineItem =
  | { kind: "thought"; key: string; step: number; text: string; model?: string; costUsd?: number }
  | ToolItem
  | { kind: "note"; key: string; text: string; tone: "muted" | "warning" | "danger" };

type LlmOut = { text?: string | null; calls?: { name: string; input: unknown }[] };
type ToolOut = { output?: string; isError?: boolean; durationMs?: number };

/** Builds timeline items from saved Step rows. Tool rows belong to the latest model step before them. */
export function fromSteps(steps: StepRow[]): { items: TimelineItem[]; lastStep: number } {
  const items: TimelineItem[] = [];
  let step = 0;
  // Cost of the latest model step not yet shown on an item.
  let unshownCost: number | undefined;
  for (const s of steps) {
    const name = s.name ?? "";
    if (s.kind === "llm") {
      if (name.startsWith("compaction:")) {
        items.push({ kind: "note", key: s.id, text: "Context compacted: older steps were summarized", tone: "muted" });
        continue;
      }
      if (name.startsWith("memory_pass:")) continue; // housekeeping, not part of the work
      step = (s.input as { step?: number } | null)?.step ?? step + 1;
      const out = (s.output ?? {}) as LlmOut;
      unshownCost = s.costUsd > 0 ? s.costUsd : undefined;
      if (out.text) {
        items.push({ kind: "thought", key: s.id, step, text: out.text, model: name, ...(unshownCost !== undefined ? { costUsd: unshownCost } : {}) });
        unshownCost = undefined;
      }
      continue;
    }
    const input = (s.input as { input?: unknown } | null)?.input;
    const out = (s.output ?? {}) as ToolOut;
    items.push({
      kind: "tool",
      key: s.id,
      step,
      name,
      input,
      ...(out.output !== undefined ? { output: out.output } : {}),
      ...(out.isError !== undefined ? { isError: out.isError } : {}),
      ...(s.durationMs !== null ? { durationMs: s.durationMs } : {}),
      ...(unshownCost !== undefined ? { costUsd: unshownCost } : {}),
    });
    unshownCost = undefined;
  }
  return { items, lastStep: step };
}

/** Adds live events for steps after `lastStep` (not saved yet) to the saved items. */
export function withLive(base: { items: TimelineItem[]; lastStep: number }, events: RunEvent[]): TimelineItem[] {
  const items = [...base.items];
  events.forEach((e, i) => {
    const key = `live-${i}`;
    switch (e.type) {
      case "llm":
        if (e.step <= base.lastStep) return;
        if (e.text) items.push({ kind: "thought", key, step: e.step, text: e.text });
        (e.toolCalls ?? []).forEach((c, j) => items.push({ kind: "tool", key: `${key}-${j}`, step: e.step, name: c.name, input: c.input }));
        return;
      case "tool_result": {
        if (e.step <= base.lastStep) return;
        const pending = items.find((it): it is ToolItem => it.kind === "tool" && it.step === e.step && it.name === e.name && it.output === undefined);
        if (pending) Object.assign(pending, { output: e.output, durationMs: e.durationMs });
        else items.push({ kind: "tool", key, step: e.step, name: e.name, input: undefined, output: e.output, durationMs: e.durationMs });
        return;
      }
      case "review":
        if (e.verdict !== "allow") items.push({ kind: "note", key, text: `Reviewer ${e.verdict === "block" ? "blocked" : "asked a human about"} ${e.tool}: ${e.reason}`, tone: e.verdict === "block" ? "danger" : "warning" });
        return;
      case "model_switch":
        // Live only: after a reload the saved step's model name ("ollama/…") still shows where it ran.
        items.push({ kind: "note", key, text: `Model switch at step ${e.step}: ${e.from} → ${e.to} (${e.reason.replace(/_/g, " ")})`, tone: "warning" });
        return;
      case "message":
        // Harness notes (approvals, memory, sandbox pause) and the user's own follow-up messages.
        if (e.text.startsWith("user: ")) items.push({ kind: "note", key, text: `You: ${e.text.slice(6)}`, tone: "muted" });
        else items.push({ kind: "note", key, text: e.text, tone: /fail|warning|stopped/i.test(e.text) ? "warning" : "muted" });
        return;
      default:
        return;
    }
  });
  return items;
}
