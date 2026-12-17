import type { RunEvent } from "@harness/shared";
import { describe, expect, it } from "vitest";
import type { StepRow } from "../src/lib/api";
import { describeCron, describeInterval } from "../src/lib/cron";
import { formatCost, formatDuration, shortId, timeAgo, unwrapUntrusted } from "../src/lib/format";
import { foldLive, isActive } from "../src/lib/run-live";
import { prettyBash, terminalText } from "../src/lib/terminal";
import { fromSteps, withLive } from "../src/lib/timeline";

let n = 0;
const row = (r: Partial<StepRow> & Pick<StepRow, "kind">): StepRow => ({
  id: `s${n++}`,
  index: n,
  name: null,
  input: null,
  output: null,
  durationMs: null,
  costUsd: 0,
  createdAt: "2026-12-16T00:00:00Z",
  ...r,
});

describe("timeline", () => {
  const saved = [
    row({ kind: "llm", name: "gpt-oss-120b", input: { step: 1 }, output: { text: "I'll list files" } }),
    row({ kind: "tool", name: "bash", input: { input: { command: "ls" } }, output: { output: "a.txt" }, durationMs: 40 }),
    row({ kind: "llm", name: "compaction:1" }),
    row({ kind: "llm", name: "memory_pass:1" }),
  ];

  it("fromSteps: thoughts, tools under the latest model step, compaction note, memory pass skipped", () => {
    const { items, lastStep } = fromSteps(saved);
    expect(lastStep).toBe(1);
    expect(items.map((i) => i.kind)).toEqual(["thought", "tool", "note"]);
    expect(items[1]).toMatchObject({ kind: "tool", step: 1, name: "bash", input: { command: "ls" }, output: "a.txt", durationMs: 40 });
  });

  it("fromSteps: each model step's cost shows once, on its thought or else on its first tool call", () => {
    const { items } = fromSteps([
      row({ kind: "llm", name: "m", input: { step: 1 }, output: { text: "plan" }, costUsd: 0.002 }),
      row({ kind: "tool", name: "bash", input: { input: {} }, output: { output: "" } }),
      // A step with tool calls only: its cost goes on the first call, not the second.
      row({ kind: "llm", name: "m", input: { step: 2 }, output: { text: null, calls: [] }, costUsd: 0.003 }),
      row({ kind: "tool", name: "bash", input: { input: {} }, output: { output: "" } }),
      row({ kind: "tool", name: "read_file", input: { input: {} }, output: { output: "" } }),
      // Free (Groq free tier / Ollama): nothing to show.
      row({ kind: "llm", name: "ollama/llama3.2", input: { step: 3 }, output: { text: "done" }, costUsd: 0 }),
    ]);
    expect(items.map((i) => (i.kind === "note" ? undefined : i.costUsd))).toEqual([0.002, undefined, 0.003, undefined, undefined]);
  });

  it("withLive: ignores events for saved steps, adds newer ones and fills a pending tool's output", () => {
    const events: RunEvent[] = [
      { type: "llm", step: 1, text: "dup" },
      { type: "llm", step: 2, text: "now running", toolCalls: [{ name: "bash", input: { command: "pwd" } }] },
      { type: "tool_result", step: 2, name: "bash", output: "/work", durationMs: 5 },
      { type: "message", text: "user: hurry up" },
      { type: "review", tool: "bash", verdict: "block", reason: "rm -rf" },
    ];
    const items = withLive(fromSteps(saved), events);
    expect(items.filter((i) => i.kind === "thought").map((i) => (i as { text: string }).text)).toEqual(["I'll list files", "now running"]);
    expect(items.find((i) => i.kind === "tool" && i.step === 2)).toMatchObject({ output: "/work", durationMs: 5 });
    expect(items.at(-2)).toMatchObject({ kind: "note", text: "You: hurry up" });
    expect(items.at(-1)).toMatchObject({ kind: "note", tone: "danger" });
  });
});

describe("terminalText", () => {
  it("prints each bash call with saved output, or the live stdout while it runs", () => {
    const items = withLive(fromSteps([]), [
      { type: "llm", step: 1, toolCalls: [{ name: "bash", input: { command: "echo hi" } }] },
      { type: "tool_result", step: 1, name: "bash", output: '<untrusted_content source="bash">\nhi\n</untrusted_content>', durationMs: 1 },
      { type: "llm", step: 2, toolCalls: [{ name: "bash", input: { command: "sleep 9" } }, { name: "read_file", input: { path: "x" } }] },
    ]);
    const text = terminalText(items, { 2: "partial" });
    expect(text).toContain("echo hi\nhi\n");
    expect(text).toMatch(/sleep 9\npartial$/);
    expect(text).not.toContain("read_file");
  });

  it("prettyBash: drops the model-facing labels, colors stderr, shows a non-zero exit code", () => {
    expect(prettyBash("exit code: 0\nstdout:\nok\n\nstderr:\n")).toBe("ok\n");
    expect(prettyBash("exit code: 2\nstdout:\n\nstderr:\nboom\n")).toBe("\x1b[31mboom\x1b[0m\n\x1b[33m[exit 2]\x1b[0m\n");
    expect(prettyBash("not the bash format")).toBe("not the bash format\n");
  });
});

describe("foldLive", () => {
  it("tracks status, cost and the pending approval", () => {
    let s = foldLive({}, { type: "approval_needed", approvalId: "a1", action: "git_push" });
    s = foldLive(s, { type: "status", status: "WAITING_APPROVAL" });
    expect(s.approval).toEqual({ approvalId: "a1", action: "git_push" });
    s = foldLive(s, { type: "status", status: "RUNNING" });
    expect(s).toMatchObject({ status: "RUNNING", approval: null });
    expect(isActive("IDLE")).toBe(true);
    expect(isActive("CANCELLED")).toBe(false);
  });
});

describe("cron", () => {
  it("describes valid expressions and macros, rejects bad ones", () => {
    expect(describeCron("0 9 * * 1-5")).toMatchObject({ ok: true, text: expect.stringContaining("09:00") });
    expect(describeCron("@daily")).toEqual({ ok: true, text: "Every day at midnight" });
    expect(describeCron("* *")).toMatchObject({ ok: false });
    expect(describeCron("99 * * * *")).toMatchObject({ ok: false });
    expect(describeInterval(3600)).toBe("Every hour");
    expect(describeInterval(90)).toBe("Every 90 seconds");
  });
});

describe("format", () => {
  it("formats cost, durations, ages and ids", () => {
    expect(formatCost(0)).toBe("$0");
    expect(formatCost(0.0012)).toBe("$0.0012");
    expect(formatCost(1.5)).toBe("$1.50");
    expect(formatDuration(450)).toBe("450ms");
    expect(formatDuration(75_000)).toBe("1m 15s");
    const now = Date.parse("2026-12-16T12:00:00Z");
    expect(timeAgo("2026-12-16T11:59:50Z", now)).toBe("just now");
    expect(timeAgo("2026-12-16T09:00:00Z", now)).toBe("3h ago");
    expect(shortId("0123456789abcdef")).toBe("01234567…");
    expect(unwrapUntrusted('<untrusted_content source="x">\nbody\n</untrusted_content>')).toBe("body");
  });
});
