import type { ConnectorRisk } from "./client.js";

export type ConnectorPreset = {
  name: string;
  title: string;
  url: string;
  authEnv: string;
  /** Read-only tools picked by default; the user can add more after "Discover". */
  allowedTools: string[];
  risk: ConnectorRisk;
  note: string;
};

/** GitHub's hosted MCP server. Needs a fine-grained token in MCP_GITHUB_TOKEN on the worker and API. */
export const GITHUB_PRESET: ConnectorPreset = {
  name: "github",
  title: "GitHub",
  url: "https://api.githubcopilot.com/mcp/",
  authEnv: "MCP_GITHUB_TOKEN",
  allowedTools: ["get_me", "search_repositories", "get_file_contents", "list_issues", "get_issue", "search_issues", "list_pull_requests", "get_pull_request"],
  risk: "review",
  note: "Set MCP_GITHUB_TOKEN to a fine-grained GitHub token (read-only is enough for the default tools).",
};

export const CONNECTOR_PRESETS: ConnectorPreset[] = [GITHUB_PRESET];
