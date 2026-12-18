import type { ToolSchema } from "@harness/shared";
import { z } from "zod";
import type { AnyTool } from "./types.js";

/** zod -> JSON Schema for the model. zod stays the source of truth; inputs are re-validated with it. */
export function toToolSchema(tool: AnyTool): ToolSchema {
  if (tool.inputJsonSchema) return { name: tool.name, description: tool.description, inputSchema: tool.inputJsonSchema };
  const { $schema: _ignored, ...inputSchema } = z.toJSONSchema(tool.schema) as Record<string, unknown>;
  // A no-input tool comes out without "required"; strict tool schemas want it listed, even empty.
  if (inputSchema.type === "object" && !("required" in inputSchema)) inputSchema.required = [];
  return { name: tool.name, description: tool.description, inputSchema };
}

/**
 * Name-only form of a tool: its name, the first sentence of its description and an open schema.
 * The model fetches the full schema with get_tool_details when it needs it. That schema arrives as a
 * tool result (appended to history), so the tool list at the head of the prompt never changes and
 * stays cached, however many tools the harness grows.
 */
export function toToolStub(tool: AnyTool): ToolSchema {
  const first = tool.description.split(/(?<=\.)\s/)[0] ?? tool.description;
  return {
    name: tool.name,
    description: `${first} Call get_tool_details for its parameters before first use.`,
    inputSchema: { type: "object" },
  };
}
