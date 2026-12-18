import { describe, expect, it } from "vitest";
import type { AgentSandbox } from "@harness/sandbox";
import { FakeSandbox } from "../test-fakes.js";
import { bashTool } from "./bash.js";
import { allTools, defaultTools, getToolDetailsTool, offeredToolSchemas, toolMap, toToolSchema } from "./registry.js";

describe("tool registry", () => {
  it("emits strict-compatible JSON schemas", () => {
    for (const tool of defaultTools) {
      const s = toToolSchema(tool).inputSchema;
      expect(s).not.toHaveProperty("$schema");
      expect(s.type).toBe("object");
      expect(s.additionalProperties).toBe(false);
      // strict tools need every property listed as required
      expect([...(s.required as string[])].sort()).toEqual(Object.keys(s.properties as object).sort());
    }
  });

  it("has the default tools with risk levels", () => {
    expect(defaultTools.map((t) => [t.name, t.risk])).toEqual([
      ["bash", "review"],
      ["read_file", "safe"],
      ["write_file", "review"],
      ["git_commit", "review"],
      ["git_push", "irreversible"],
      ["list_secrets", "safe"],
      ["bash_with_secrets", "review"],
    ]);
  });

  it("bash saves long stdout raw, so file line N is printed line N", async () => {
    const lines = Array.from({ length: 1_000 }, (_, i) => String(i + 1)).join("\n");
    const sbx = new FakeSandbox(() => ({ stdout: lines, stderr: "", exitCode: 0 }));
    const out = await bashTool.execute(sbx, { command: "seq 1000" }, { runId: "r1", userId: "u", step: 1, index: 7 });
    expect(out).toContain("saved to /tmp/harness/r1-7.stdout.txt");
    expect(sbx.files.get("/tmp/harness/r1-7.stdout.txt")!.split("\n")[499]).toBe("500");
    const short = await bashTool.execute(new FakeSandbox(() => ({ stdout: "hi", stderr: "", exitCode: 0 })), { command: "echo hi" }, { runId: "r1", userId: "u", step: 1, index: 8 });
    expect(short).not.toContain("saved to");
  });

  it("rejects duplicate names", () => {
    expect(() => toolMap([defaultTools[0]!, defaultTools[0]!])).toThrow(/Duplicate/);
  });

  it("offers tool names only, plus get_tool_details in full, in registry order", () => {
    const offered = offeredToolSchemas(["git_push", "get_tool_details", "bash"]);
    expect(offered.map((t) => t.name)).toEqual(["bash", "git_push", "get_tool_details"]);
    expect(offered[0]!.inputSchema).toEqual({ type: "object" });
    expect(offered[0]!.description).toMatch(/^Run a .*get_tool_details/s);
    expect(offered[2]!.inputSchema.properties).toHaveProperty("names");
    // Same names in any order -> byte-identical list (the head of the prompt cache).
    expect(JSON.stringify(offeredToolSchemas(["bash", "get_tool_details", "git_push"]))).toBe(JSON.stringify(offered));
  });

  it("get_tool_details returns full schemas and names unknown tools", async () => {
    const out = await getToolDetailsTool.execute({} as AgentSandbox, { names: ["read_file", "nope"] }, { runId: "r", userId: "u", step: 1, index: 0 });
    const [json, note] = out.split("\n\n");
    expect(JSON.parse(json!)).toEqual([toToolSchema(defaultTools[1]!)]);
    expect(note).toMatch(/Unknown tools: nope/);
    expect(allTools).toContain(getToolDetailsTool);
  });
});
