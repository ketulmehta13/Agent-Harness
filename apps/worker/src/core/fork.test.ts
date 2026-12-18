import { describe, expect, it } from "vitest";
import { forkNote, historyFromSteps, type StepLike } from "./fork.js";

const llm = (index: number, output: unknown, name = "model"): StepLike => ({ index, kind: "llm", name, input: { step: index }, output });
const tool = (index: number, id: string, output: string, isError = false): StepLike => ({
  index,
  kind: "tool",
  name: "bash",
  input: { id, input: {} },
  output: { output, isError },
});
const call = (id: string) => ({ id, name: "bash", input: { command: id } });

describe("historyFromSteps", () => {
  it("rebuilds assistant calls and their results, in index order", () => {
    const steps = [tool(1, "a", "A"), llm(0, { text: "plan", calls: [call("a")] }), llm(2, { text: null, calls: [call("b")] }), tool(3, "b", "B", true)];
    const { history, step } = historyFromSteps(steps);
    expect(step).toBe(2);
    expect(history).toEqual([
      { role: "assistant", text: "plan", toolCalls: [call("a")] },
      { role: "tool", results: [{ toolCallId: "a", output: "A", isError: false }] },
      { role: "assistant", toolCalls: [call("b")] },
      { role: "tool", results: [{ toolCallId: "b", output: "B", isError: true }] },
    ]);
  });

  it("answers a call whose result was never saved, so the provider accepts the history", () => {
    const { history } = historyFromSteps([llm(0, { calls: [call("a"), call("b")] }), tool(1, "a", "A")]);
    expect(history[1]).toEqual({
      role: "tool",
      results: [
        { toolCallId: "a", output: "A", isError: false },
        { toolCallId: "b", output: "Not run: bash was interrupted before it finished.", isError: true },
      ],
    });
  });

  it("skips compaction and memory rows, and tool rows with no matching call", () => {
    const steps = [
      llm(0, { calls: [call("a")] }),
      tool(1, "a", "A"),
      tool(2, "zz", "stray"),
      llm(3, { summary: "S" }, "compaction:fake"),
      llm(4, {}, "memory_pass:fake"),
    ];
    const { history, step } = historyFromSteps(steps);
    expect(step).toBe(1);
    expect(history).toHaveLength(2);
  });

  it("returns an empty history for a fork at the first step", () => {
    expect(historyFromSteps([])).toEqual({ history: [], step: 0 });
  });
});

describe("forkNote", () => {
  it("says where the fork continues and whether files were restored", () => {
    expect(forkNote(4, true)).toMatch(/continues at step 4.*restored from a snapshot/s);
    expect(forkNote(4, false)).toMatch(/sandbox is new/);
  });
});
