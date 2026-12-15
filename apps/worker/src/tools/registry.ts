import type { ToolSchema } from "@harness/shared";
import { z } from "zod";
import { bashTool } from "./bash.js";
import { gitPushTool } from "./git-push.js";
import { readFileTool } from "./read-file.js";
import { writeFileTool } from "./write-file.js";
import type { AnyTool } from "./types.js";

export const defaultTools: AnyTool[] = [bashTool, readFileTool, writeFileTool, gitPushTool] as AnyTool[];

/** zod -> JSON Schema for the model. zod stays the source of truth; inputs are re-validated with it. */
export function toToolSchema(tool: AnyTool): ToolSchema {
  const { $schema: _ignored, ...inputSchema } = z.toJSONSchema(tool.schema) as Record<string, unknown>;
  return { name: tool.name, description: tool.description, inputSchema };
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
