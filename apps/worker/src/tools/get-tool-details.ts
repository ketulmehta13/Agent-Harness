import { z } from "zod";
import { toToolSchema } from "./schema.js";
import type { AnyTool, Tool } from "./types.js";

export const GET_TOOL_DETAILS = "get_tool_details";

const schema = z.strictObject({
  names: z.array(z.string()).min(1).max(20).describe("Tool names to describe."),
});

/**
 * Harness meta-tool: returns the full description and JSON input schema of other tools, so the
 * prompt can carry only tool names (see toToolStub). Pure lookup; it never touches the sandbox.
 * Built from a tool list (not imported from the registry) to avoid an import cycle.
 */
export function makeGetToolDetails(tools: AnyTool[]): Tool<z.infer<typeof schema>> {
  const byName = new Map(tools.map((t) => [t.name, t]));
  return {
    name: GET_TOOL_DETAILS,
    description:
      "Get the full description and JSON input schema of one or more tools. Tools are listed by name only; call this before using a tool for the first time.",
    schema,
    risk: "safe",
    async execute(_sbx, { names }) {
      const found = names.flatMap((n) => {
        const t = byName.get(n);
        return t ? [toToolSchema(t)] : [];
      });
      const unknown = names.filter((n) => !byName.has(n));
      const parts = [JSON.stringify(found, null, 2)];
      if (unknown.length) parts.push(`Unknown tools: ${unknown.join(", ")}. Available: ${[...byName.keys()].join(", ")}.`);
      return parts.join("\n\n");
    },
  };
}
