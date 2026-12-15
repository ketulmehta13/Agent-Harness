import { describe, expect, it } from "vitest";
import { defaultTools, toolMap, toToolSchema } from "./registry.js";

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
      ["git_push", "irreversible"],
    ]);
  });

  it("rejects duplicate names", () => {
    expect(() => toolMap([defaultTools[0]!, defaultTools[0]!])).toThrow(/Duplicate/);
  });
});
