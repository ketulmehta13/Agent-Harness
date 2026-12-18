// MCP connectors: talk to a user-added MCP server over Streamable HTTP. One short connection per
// operation (list or call), so nothing is held open between a run's steps and a retry starts clean.
//
// Two guards, because the URL and the token's env name come from a user, and the worker runs inside
// the operator's network:
// - URL: https only (http just for hosts listed in MCP_INSECURE_HOSTS, e.g. a local test server).
//   Redirects to another origin are refused (the SDK's default redirectPolicy "same-origin").
// - Token: read from a worker env var whose name starts with MCP_, so a connector can't name
//   JWT_SECRET or GROQ_API_KEY and have it sent to its own server. The value goes only in the
//   Authorization header, never into the model's context.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type ConnectorRisk = "safe" | "review" | "irreversible";

/** The parts of a Connector row the client needs. */
export type ConnectorTarget = {
  id: string;
  /** Slug, part of the tool names the model sees: mcp__<name>__<tool>. */
  name: string;
  url: string;
  /** Name of the worker env var holding a bearer token (MCP_*), or null. */
  authEnv: string | null;
};

export type McpToolInfo = { name: string; description: string; inputSchema: Record<string, unknown> };

export const AUTH_ENV_PATTERN = /^MCP_[A-Z0-9_]{1,60}$/;
export const CONNECTOR_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,23}$/;
const TIMEOUT_MS = 30_000;

/** Why this URL can't be used, or null when it can. */
export function connectorUrlProblem(url: string, env: NodeJS.ProcessEnv = process.env): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "not a valid URL";
  }
  if (u.username || u.password) return "credentials in the URL are not allowed (use an MCP_* env var)";
  if (u.protocol === "https:") return null;
  const insecure = (env.MCP_INSECURE_HOSTS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (u.protocol === "http:" && insecure.includes(u.hostname.toLowerCase())) return null;
  return "must be an https:// URL";
}

/** Authorization header from the connector's env var; {} when there's none or it isn't set. */
export function authHeaders(authEnv: string | null, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (!authEnv) return {};
  if (!AUTH_ENV_PATTERN.test(authEnv)) throw new Error(`token env var must be named MCP_* (got ${authEnv})`);
  const token = env[authEnv]?.trim();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Opens a session, runs fn, always closes. */
export async function withConnector<T>(c: ConnectorTarget, fn: (client: Client) => Promise<T>, env: NodeJS.ProcessEnv = process.env): Promise<T> {
  const problem = connectorUrlProblem(c.url, env);
  if (problem) throw new Error(`connector ${c.name}: URL ${problem}`);
  const transport = new StreamableHTTPClientTransport(new URL(c.url), { requestInit: { headers: authHeaders(c.authEnv, env) } });
  const client = new Client({ name: "agent-harness", version: "1.0.0" });
  await client.connect(transport, { timeout: TIMEOUT_MS });
  try {
    return await fn(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}

/** Every tool the server offers (all pages, capped at 500). */
export async function listServerTools(c: ConnectorTarget, env: NodeJS.ProcessEnv = process.env): Promise<McpToolInfo[]> {
  return withConnector(
    c,
    async (client) => {
      const out: McpToolInfo[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : {}, { timeout: TIMEOUT_MS });
        for (const t of page.tools) out.push({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema as Record<string, unknown> });
        cursor = page.nextCursor;
      } while (cursor && out.length < 500);
      return out;
    },
    env,
  );
}

export type McpCallResult = { text: string; isError: boolean };

/** Calls one tool and flattens its content to text (non-text parts become a short placeholder). */
export async function callServerTool(c: ConnectorTarget, tool: string, args: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): Promise<McpCallResult> {
  return withConnector(
    c,
    async (client) => {
      const res = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: TIMEOUT_MS });
      const parts = Array.isArray(res.content) ? (res.content as { type: string; text?: string; resource?: { uri?: string; text?: string } }[]) : [];
      const text = parts
        .map((p) => {
          if (p.type === "text") return p.text ?? "";
          if (p.type === "resource") return p.resource?.text ?? `[resource ${p.resource?.uri ?? ""}]`;
          return `[${p.type} content omitted]`;
        })
        .join("\n");
      const structured = !text && res.structuredContent ? JSON.stringify(res.structuredContent, null, 2) : "";
      return { text: text || structured || "(no content)", isError: res.isError === true };
    },
    env,
  );
}

/** The name the model sees. Model APIs cap tool names at 64 chars of [a-zA-Z0-9_-]. */
export function mcpToolName(connector: string, tool: string): string {
  return `mcp__${connector}__${tool.replace(/[^a-zA-Z0-9_-]/g, "_")}`.slice(0, 64);
}
