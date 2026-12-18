// A connector tool as a harness Tool: the input is checked against the server's JSON schema by the
// server itself (we only require an object), and the result comes back as untrusted content (rule 5).
import { callServerTool } from "@harness/mcp";
import { z } from "zod";
import { wrapUntrusted } from "../lib/untrusted.js";
import type { McpToolDef } from "./mcp-types.js";
import type { AnyTool } from "./types.js";

const anyObject = z.record(z.string(), z.unknown());

export function mcpTool(def: McpToolDef, env: NodeJS.ProcessEnv = process.env): AnyTool {
  return {
    name: def.name,
    description: def.description || `Tool ${def.remoteName} from the ${def.connector.name} connector.`,
    schema: anyObject as z.ZodType<unknown>,
    inputJsonSchema: def.inputSchema,
    risk: def.risk,
    // The sandbox isn't used: the call goes from the worker to the MCP server.
    async execute(_sbx, input) {
      const r = await callServerTool(def.connector, def.remoteName, input as Record<string, unknown>, env);
      const body = wrapUntrusted(`mcp:${def.connector.name}/${def.remoteName}`, r.text);
      // Thrown errors become isError results in executeToolCall.
      if (r.isError) throw new Error(`the server returned an error:\n${body}`);
      return body;
    },
  };
}
