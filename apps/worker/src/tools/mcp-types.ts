// Type only (no runtime imports): the workflow carries these in RunConfig and passes them to activities.
import type { Risk } from "./types.js";

/** One connector tool a run may call, as startRun resolved it. Holds no token, only the env var's name. */
export type McpToolDef = {
  /** What the model sees: mcp__<connector>__<tool>. */
  name: string;
  /** The tool's name on the MCP server. */
  remoteName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  risk: Risk;
  connector: { id: string; name: string; url: string; authEnv: string | null };
};

export const MCP_PREFIX = "mcp__";
