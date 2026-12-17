import { LLMStopError } from "@harness/llm";
import type { RunEvent } from "@harness/shared";
import { describe, expect, it } from "vitest";
import { runAgentLoop } from "./loop.js";
import { FakeSandbox, ScriptedLLM } from "./test-fakes.js";

const call = (id: string, name: string, input: unknown) => ({ id, name, input });

describe("runAgentLoop", () => {
  it("runs tools, feeds results back, and completes", async () => {
    const sbx = new FakeSandbox(() => ({ stdout: "2 3 5\n", stderr: "", exitCode: 0 }));
    const llm = new ScriptedLLM([
      { type: "tool_calls", calls: [call("a", "write_file", { path: "p.py", content: "print(1)" })] },
      { type: "tool_calls", calls: [call("b", "bash", { command: "python p.py" })] },
      { type: "final", text: "Primes: 2 3 5" },
    ]);
    const events: RunEvent[] = [];
    const res = await runAgentLoop({ runId: "r1", task: "primes", llm, sandbox: sbx, onEvent: (e) => events.push(e) });

    expect(res.status).toBe("COMPLETED");
    expect(res.finalText).toBe("Primes: 2 3 5");
    expect(res.steps).toBe(3);
    expect(sbx.files.get("p.py")).toBe("print(1)");
    expect(sbx.commands).toEqual(["python p.py"]);

    // The model saw the tool result, wrapped as untrusted.
    const third = llm.requests[2]!.messages.at(-1);
    expect(third).toMatchObject({ role: "tool", results: [{ toolCallId: "b", isError: false }] });
    expect(JSON.stringify(third)).toContain('<untrusted_content source=\\"bash\\">');

    expect(events.map((e) => e.type)).toEqual([
      "status", "usage", "llm", "tool_result", "usage", "llm", "stdout", "tool_result", "usage", "llm", "message", "status",
    ]);
    expect(events.at(-1)).toEqual({ type: "status", status: "COMPLETED" });
    expect(res.usage.inputTokens).toBe(300);
  });

  it("keeps the system prompt and first message stable across steps (prompt cache)", async () => {
    const llm = new ScriptedLLM([
      { type: "tool_calls", calls: [call("a", "bash", { command: "true" })] },
      { type: "final", text: "ok" },
    ]);
    await runAgentLoop({ runId: "r", task: "t", context: { x: 1 }, llm, sandbox: new FakeSandbox() });
    const [a, b] = llm.requests;
    expect(a!.system).toBe(b!.system);
    expect(a!.messages[0]).toEqual(b!.messages[0]);
    expect(a!.system).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(a!.messages[0]).toMatchObject({ content: expect.stringContaining('<untrusted_content source="run-context">') });
  });

  it("turns unknown tools and invalid input into error results instead of crashing", async () => {
    const llm = new ScriptedLLM([
      { type: "tool_calls", calls: [call("a", "rm_rf", {}), call("b", "bash", { cmd: "ls" })] },
      { type: "final", text: "gave up" },
    ]);
    const res = await runAgentLoop({ runId: "r", task: "t", llm, sandbox: new FakeSandbox() });
    expect(res.status).toBe("COMPLETED");
    const toolMsg = llm.requests[1]!.messages.at(-1);
    if (toolMsg?.role !== "tool") throw new Error("expected tool message");
    expect(toolMsg.results.every((r) => r.isError)).toBe(true);
    expect(toolMsg.results[0]!.output).toContain("Unknown tool");
    expect(toolMsg.results[1]!.output).toContain("Invalid input");
    // The error carries the real schema, so the model can fix `cmd` -> `command` without get_tool_details.
    expect(toolMsg.results[1]!.output).toMatch(/Expected input \(JSON Schema\): \{.*"command"/);
  });

  it("reports tool exceptions as error results", async () => {
    const llm = new ScriptedLLM([
      { type: "tool_calls", calls: [call("a", "read_file", { path: "missing.txt" })] },
      { type: "final", text: "done" },
    ]);
    await runAgentLoop({ runId: "r", task: "t", llm, sandbox: new FakeSandbox() });
    const toolMsg = llm.requests[1]!.messages.at(-1);
    expect(toolMsg).toMatchObject({ role: "tool", results: [{ isError: true }] });
  });

  it("stops at the step limit", async () => {
    const loopForever = Array.from({ length: 5 }, (_, i) => ({
      type: "tool_calls" as const,
      calls: [call(`c${i}`, "bash", { command: "true" })],
    }));
    const res = await runAgentLoop({
      runId: "r", task: "t", llm: new ScriptedLLM(loopForever), sandbox: new FakeSandbox(), limits: { maxSteps: 3 },
    });
    expect(res.status).toBe("FAILED");
    expect(res.steps).toBe(3);
    expect(res.error).toContain("step limit");
  });

  it("stops when the cost limit is crossed", async () => {
    const llm = new ScriptedLLM([{ type: "tool_calls", calls: [call("a", "bash", { command: "true" })] }]);
    const sbx = new FakeSandbox();
    const res = await runAgentLoop({ runId: "r", task: "t", llm, sandbox: sbx, limits: { maxCostUsd: 0.000001 } });
    expect(res.status).toBe("FAILED");
    expect(res.error).toContain("cost limit");
    expect(sbx.commands).toEqual([]); // the tool never ran
  });

  it("stops when wall time runs out", async () => {
    let t = 0;
    const llm = new ScriptedLLM([{ type: "tool_calls", calls: [call("a", "bash", { command: "true" })] }]);
    const res = await runAgentLoop({
      runId: "r", task: "t", llm, sandbox: new FakeSandbox(), limits: { maxWallMs: 1_000 }, now: () => (t += 600),
    });
    expect(res.status).toBe("FAILED");
    expect(res.error).toContain("wall time");
  });

  it("fails cleanly on a model refusal", async () => {
    const llm = { chat: async () => { throw new LLMStopError("refusal", "declined"); } };
    const res = await runAgentLoop({ runId: "r", task: "t", llm, sandbox: new FakeSandbox() });
    expect(res.status).toBe("FAILED");
    expect(res.error).toBe("refusal: declined");
  });

  it("truncates long tool output and saves the full text in the sandbox", async () => {
    const big = "x".repeat(25_000);
    const sbx = new FakeSandbox(() => ({ stdout: big, stderr: "", exitCode: 0 }));
    const llm = new ScriptedLLM([
      { type: "tool_calls", calls: [call("a", "bash", { command: "yes" })] },
      { type: "final", text: "ok" },
    ]);
    await runAgentLoop({ runId: "r9", task: "t", llm, sandbox: sbx });
    const toolMsg = llm.requests[1]!.messages.at(-1);
    if (toolMsg?.role !== "tool") throw new Error("expected tool message");
    expect(toolMsg.results[0]!.output.length).toBeLessThanOrEqual(10_000);
    expect(toolMsg.results[0]!.output).toContain("/tmp/harness/r9-1-a.txt");
    expect(sbx.files.get("/tmp/harness/r9-1-a.txt")).toContain(big);
  });
});
