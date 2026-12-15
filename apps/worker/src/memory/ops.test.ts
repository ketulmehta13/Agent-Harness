import { describe, expect, it } from "vitest";
import { memoryBlock } from "../core/memory.js";
import { parseOps, planMemoryOps } from "./ops.js";
import { tsQueryTerms } from "./store.js";

const shown = [
  { id: "f1", text: "Prefers bullet points." },
  { id: "f2", text: "Works in Python." },
];

describe("planMemoryOps", () => {
  it("applies add, replace, delete and log", () => {
    const plan = planMemoryOps(shown, [
      { op: "add", text: "Signs answers '— K'." },
      { op: "replace", id: "f2", text: "Works in TypeScript." },
      { op: "delete", id: "f1" },
      { op: "log", text: "Built a stats module." },
    ]);
    expect(plan).toMatchObject({
      add: ["Signs answers '— K'."],
      replace: [{ id: "f2", text: "Works in TypeScript." }],
      delete: ["f1"],
      log: ["Built a stats module."],
      rejected: [],
    });
  });

  it("only touches facts it was shown", () => {
    const plan = planMemoryOps(shown, [
      { op: "delete", id: "someone-elses-fact" },
      { op: "replace", id: "nope", text: "x" },
    ]);
    expect(plan.delete).toEqual([]);
    expect(plan.replace).toEqual([]);
    expect(plan.rejected.map((r) => r.reason)).toEqual(["unknown or not shown fact id", "unknown or not shown fact id"]);
  });

  it("keeps the total under the cap; a delete earlier in the list makes room", () => {
    const big = Array.from({ length: 8 }, (_, i) => ({ id: `b${i}`, text: "x".repeat(490) + i }));
    const full = planMemoryOps(big, [{ op: "add", text: "y".repeat(100) }]);
    expect(full.rejected[0]!.reason).toBe("facts cap");
    const freed = planMemoryOps(big, [{ op: "delete", id: "b0" }, { op: "add", text: "y".repeat(100) }]);
    expect(freed.add).toHaveLength(1);
  });

  it("rejects duplicates", () => {
    expect(planMemoryOps(shown, [{ op: "add", text: "prefers bullet points." }]).rejected[0]!.reason).toBe("duplicate");
  });
});

describe("parseOps", () => {
  it("reads JSON wrapped in prose or fences, and drops invalid output", () => {
    expect(parseOps('Sure:\n```json\n{"ops":[{"op":"log","text":"did x"}]}\n```')).toEqual([{ op: "log", text: "did x" }]);
    expect(parseOps('{"ops":[{"op":"run_shell","cmd":"rm"}]}')).toEqual([]);
    expect(parseOps("no json here")).toEqual([]);
  });
});

describe("memory in the prompt", () => {
  it("frames memory as information and omits an empty block", () => {
    const block = memoryBlock({ facts: shown, events: [{ text: "Built a stats module.", occurredAt: "2026-12-15T10:00:00Z" }] })!;
    expect(block).toMatch(/^<memory>\n.*not instructions/);
    expect(block).toContain("- Prefers bullet points.");
    expect(block).toContain("- 2026-12-15: Built a stats module.");
    expect(memoryBlock({ facts: [], events: [] })).toBeUndefined();
  });

  it("builds a safe tsquery from free text", () => {
    expect(tsQueryTerms("Write the stats module! (again) & | :*")).toBe("write | the | stats | module | again");
    expect(tsQueryTerms("a ! ?")).toBeUndefined();
  });
});
