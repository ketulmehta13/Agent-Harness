// The memory pass's output, validated. The model proposes; this code decides what is allowed.
import { z } from "zod";
// Shared with the API, so a fact added by hand on /memory obeys the same limits.
import { FACT_MAX_CHARS, FACTS_CAP_CHARS } from "@harness/shared";
import type { FactView } from "../core/memory.js";

const text = z.string().trim().min(1).max(FACT_MAX_CHARS);
export const MemoryOps = z.object({
  ops: z
    .array(
      z.discriminatedUnion("op", [
        z.object({ op: z.literal("add"), text }),
        z.object({ op: z.literal("replace"), id: z.string(), text }),
        z.object({ op: z.literal("delete"), id: z.string() }),
        z.object({ op: z.literal("log"), text }),
      ]),
    )
    .max(20),
});
export type MemoryOp = z.infer<typeof MemoryOps>["ops"][number];

export type MemoryPlan = {
  add: string[];
  replace: { id: string; text: string }[];
  delete: string[];
  log: string[];
  /** Ops refused, with the reason (logged for audit). */
  rejected: { op: MemoryOp; reason: string }[];
};

/**
 * Applies the rules to proposed ops:
 * - replace/delete only facts that were shown to the model (it can't touch what it never saw);
 * - the total size of facts stays under FACTS_CAP_CHARS, checked in order, so a replace or delete
 *   earlier in the list can make room for an add.
 */
export function planMemoryOps(shown: FactView[], ops: MemoryOp[]): MemoryPlan {
  const facts = new Map(shown.map((f) => [f.id, f.text]));
  const plan: MemoryPlan = { add: [], replace: [], delete: [], log: [], rejected: [] };
  let total = [...facts.values()].reduce((n, t) => n + t.length, 0);

  for (const op of ops) {
    if (op.op === "log") {
      plan.log.push(op.text);
    } else if (op.op === "delete") {
      const old = facts.get(op.id);
      if (old === undefined) plan.rejected.push({ op, reason: "unknown or not shown fact id" });
      else {
        facts.delete(op.id);
        total -= old.length;
        plan.delete.push(op.id);
      }
    } else if (op.op === "replace") {
      const old = facts.get(op.id);
      if (old === undefined) plan.rejected.push({ op, reason: "unknown or not shown fact id" });
      else if (total - old.length + op.text.length > FACTS_CAP_CHARS) plan.rejected.push({ op, reason: "facts cap" });
      else {
        facts.set(op.id, op.text);
        total += op.text.length - old.length;
        plan.replace.push({ id: op.id, text: op.text });
      }
    } else if (total + op.text.length > FACTS_CAP_CHARS) {
      plan.rejected.push({ op, reason: "facts cap" });
    } else if ([...facts.values(), ...plan.add].some((t) => t.toLowerCase() === op.text.toLowerCase())) {
      plan.rejected.push({ op, reason: "duplicate" });
    } else {
      total += op.text.length;
      plan.add.push(op.text);
    }
  }
  return plan;
}

/** Pulls the first JSON object out of a model reply (models sometimes wrap it in prose or fences). */
export function parseOps(reply: string): MemoryOp[] {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  try {
    const parsed = MemoryOps.safeParse(JSON.parse(reply.slice(start, end + 1)));
    return parsed.success ? parsed.data.ops : [];
  } catch {
    return [];
  }
}
