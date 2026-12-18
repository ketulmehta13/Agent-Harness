import type { ToolSchema } from "@harness/shared";
import { bashWithSecretsTool, listSecretsTool } from "./secret-tools.js";
import { bashTool } from "./bash.js";
import { makeGetToolDetails } from "./get-tool-details.js";
import { memorySearchTool, readSkillTool, scratchpadTool } from "./memory-tools.js";
import { sendToUserTool } from "./send-to-user.js";
import { spawnHelperTool } from "./spawn-helper.js";
import { delegateParallelTool } from "./delegate-parallel.js";
import { gitCommitTool } from "./git-commit.js";
import { gitPushTool } from "./git-push.js";
import { readFileTool } from "./read-file.js";
import { toToolSchema, toToolStub } from "./schema.js";
import { mcpTool } from "./mcp-tool.js";
import type { McpToolDef } from "./mcp-types.js";
import type { AnyTool } from "./types.js";
import { writeFileTool } from "./write-file.js";

export { toToolSchema, toToolStub };

/** Tools an agent can be given (the API validates agent configs against these names). */
// Secret tools last: appending keeps the existing tools' order (the head of the prompt cache) unchanged.
export const defaultTools: AnyTool[] = [bashTool, readFileTool, writeFileTool, gitCommitTool, gitPushTool, listSecretsTool, bashWithSecretsTool] as AnyTool[];

/** Harness tools offered to every run (not agent-selectable): memory, skills, delegation, output. */
// delegate_parallel last: appended, so the cached head of the tool list is unchanged.
const memoryTools = [memorySearchTool, scratchpadTool, readSkillTool, spawnHelperTool, sendToUserTool, delegateParallelTool] as AnyTool[];

/** Harness meta-tool, offered to every run: the full schemas behind the name-only tool list. */
export const getToolDetailsTool = makeGetToolDetails([...defaultTools, ...memoryTools]) as AnyTool;

/** Every harness tool, by name: runConfig adds these to each run's tool list. */
export const HARNESS_TOOLS: string[] = [getToolDetailsTool, ...memoryTools].map((t) => t.name);

/** Everything the worker can run, in a fixed order (the order is part of the cached prompt prefix). */
export const allTools: AnyTool[] = [...defaultTools, getToolDetailsTool, ...memoryTools];

/**
 * The tool list sent to the model: get_tool_details in full, every other tool as a name-only stub.
 * Filtered in registry order, so the list (the head of the prompt cache) is stable for a given set.
 */
export function offeredToolSchemas(names: string[], mcp: Pick<McpToolDef, "name" | "description">[] = []): ToolSchema[] {
  const own = allTools.filter((t) => names.includes(t.name)).map((t) => (t === getToolDetailsTool ? toToolSchema(t) : toToolStub(t)));
  // Connector tools after the harness's own, in the order startRun fixed: stable for the prompt cache.
  const connectors = mcp
    .filter((d) => names.includes(d.name))
    .map((d) => {
      const first = d.description.split(/(?<=\.)\s/)[0] || `A tool from an MCP connector.`;
      return { name: d.name, description: `${first} Call get_tool_details for its parameters before first use.`, inputSchema: { type: "object" } };
    });
  return [...own, ...connectors];
}

/** The tools runTool can execute: the harness's own plus this run's connector tools (get_tool_details knows both). */
export function toolsWith(mcp: McpToolDef[]): Map<string, AnyTool> {
  if (!mcp.length) return toolMap(allTools);
  const extra = mcp.map((d) => mcpTool(d));
  const details = makeGetToolDetails([...defaultTools, ...memoryTools, ...extra]) as AnyTool;
  return toolMap([...allTools.map((t) => (t === getToolDetailsTool ? details : t)), ...extra]);
}

export function toolMap(tools: AnyTool[]): Map<string, AnyTool> {
  const map = new Map<string, AnyTool>();
  for (const t of tools) {
    if (map.has(t.name)) throw new Error(`Duplicate tool name: ${t.name}`);
    if (t.description.length >= 4_000) throw new Error(`Tool ${t.name}: description must be < 4,000 chars`);
    map.set(t.name, t);
  }
  return map;
}
