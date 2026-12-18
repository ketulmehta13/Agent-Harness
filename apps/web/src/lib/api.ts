import type { Role } from "@harness/shared/workspace";
import { getWorkspaceId, setWorkspaceId } from "./workspace-store";
// Typed client for the control-plane API (apps/api). The JWT goes in the Authorization header;
// only the SSE stream takes it as ?access_token=, because EventSource can't set headers.
import type { RunStatus } from "@harness/shared";
import { clearSession, getToken } from "./session";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export type RunSource = "chat" | "cron" | "webhook" | "api";
export type Usage = { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };

export type Run = {
  id: string;
  workflowId: string;
  agentId: string | null;
  source: RunSource;
  task: string;
  status: RunStatus;
  threadId: string | null;
  error: string | null;
  finalText: string | null;
  usage: Usage | null;
  costUsd: number;
  /** Runs in the desktop sandbox: the run page shows a live view. */
  desktop?: boolean;
  /** Set on a fork or replay: the run it came from, and (forks) the step it redid from. */
  forkOfRunId?: string | null;
  forkAtStep?: number | null;
  stepCount?: number; // only on list rows (GET /runs)
  createdAt: string;
  finishedAt: string | null;
};
export type StepRow = {
  id: string;
  index: number;
  kind: "llm" | "tool";
  name: string | null;
  input: unknown;
  output: unknown;
  durationMs: number | null;
  /** Model cost of this step (0 for tool steps). */
  costUsd: number;
  createdAt: string;
};
export type Approval = { id: string; stepIndex: number; tool: string; input: unknown; status: "PENDING" | "APPROVED" | "REJECTED" | "TIMED_OUT" | "CANCELLED"; createdAt: string };
export type UserMessage = { id: string; index: number; text: string; createdAt: string };
/** A send_to_user message across all runs (GET /messages), with the run that sent it. */
export type InboxMessage = { id: string; text: string; createdAt: string; run: { id: string; task: string; source: RunSource; status: RunStatus } };
export type RunDetail = Run & {
  steps: StepRow[];
  approvals: Approval[];
  userMessages: UserMessage[];
  agent: { id: string; name: string; model: string | null; maxSteps: number } | null;
  /** Sandbox snapshots taken before risky steps (Step row indexes): where a fork restores files from. */
  checkpoints?: { stepIndex: number; createdAt: string }[];
  /** The caller's role in the run's workspace: the page hides what they can't do. */
  yourRole?: Role;
};
export type Workspace = { id: string; name: string; personal: boolean; role: Role; members: number };
export type Member = { userId: string; email: string; role: Role; joinedAt: string };
export type Invite = { id: string; email: string; role: Role; expiresAt: string; createdAt: string };
export type InvitePreview = { workspace: { id: string; name: string }; email: string; role: Role; expired: boolean; accepted: boolean };
export type Agent = {
  id: string;
  name: string;
  systemPrompt: string;
  model: string | null;
  tools: string[];
  maxSteps: number;
  allowOut: string[];
  /** Git author for the agent's commits; null = agent name / your account email. */
  gitName: string | null;
  gitEmail: string | null;
  createdAt: string;
  updatedAt: string;
};
export type AgentInput = Pick<Agent, "name" | "systemPrompt" | "model" | "tools" | "maxSteps" | "allowOut" | "gitName" | "gitEmail">;
export type Schedule = { id: string; task: string; agentId?: string; cron?: string; intervalSeconds?: number; nextRunAt?: string; paused: boolean };
export type Me = {
  user: { id: string; email: string; createdAt: string };
  integrations: { llmProvider: "groq" | "claude"; groq: boolean; anthropic: boolean; e2b: boolean; sandbox: "local" | "e2b" | "firecracker"; githubWebhook: boolean } | null;
};
/** Today's spend against the daily budget (UTC day). dailyBudgetUsd null = no cap. */
export type ConnectorRisk = "safe" | "review" | "irreversible";
/** An MCP server the user's runs can call. tokenSet: whether the named MCP_* env var is set on the server (never its value). */
export type Connector = {
  id: string;
  name: string;
  url: string;
  authEnv: string | null;
  allowedTools: string[];
  risk: ConnectorRisk;
  agentId: string | null;
  enabled: boolean;
  tokenSet: boolean | null;
  updatedAt: string;
};
export type ConnectorInput = Pick<Connector, "name" | "url" | "authEnv" | "allowedTools" | "risk" | "agentId" | "enabled">;
export type ConnectorPreset = { name: string; title: string; url: string; authEnv: string; allowedTools: string[]; risk: ConnectorRisk; note: string; tokenSet: boolean };
export type DiscoveredTool = { name: string; description: string };

/** GET /me/notifications: "available" = set up on the server; linked/enabled = the user's choice. */
export type NotificationSettings = {
  telegram: { available: boolean; linked: boolean; botUsername: string | null };
  email: { available: boolean; enabled: boolean; address: string };
};
export type TelegramLink = { code: string; url: string | null; expiresAt: string };
export type BudgetStatus = { spentTodayUsd: number; dailyBudgetUsd: number | null; exceeded: boolean; resetsAt: string };
/** GET /usage: spend from the cost ledger (every paid model call, including reviewer and housekeeping calls). */
export type UsageReport = {
  today: BudgetStatus;
  days: { day: string; costUsd: number; calls: number }[];
  agents: { agentId: string | null; name: string; costUsd: number; calls: number }[];
  models: { model: string; costUsd: number; inputTokens: number; outputTokens: number; calls: number }[];
  /** Spend paid with the user's own key: inside the totals above, outside today's budget. */
  byok?: { todayUsd: number; last30DaysUsd: number; calls30Days: number };
};
export type LlmKeyProvider = "groq" | "claude";
/** GET /me/llm-keys: saved keys (last 4 characters only), whether the server can store them, which provider runs use. */
export type LlmKeys = {
  keys: { provider: LlmKeyProvider; last4: string; createdAt: string; updatedAt: string }[];
  available: boolean;
  activeProvider: LlmKeyProvider | null;
};
export type AuthResult = { token: string; user: { id: string; email: string } };
/** A file in or out of a run: "input" = attached on the run form, "output" = saved from ./outputs/. */
export type RunFile = { id: string; kind: "input" | "output"; name: string; size: number; createdAt: string; updatedAt: string };
export type UploadedFile = { id: string; name: string; size: number };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** fetch + JSON + the bearer token. A 401 on an authenticated call ends the session. */
const NOT_MEMBER = "you are not a member of this workspace";
const workspaceHeader = (): Record<string, string> => {
  const id = getWorkspaceId();
  return id ? { "X-Workspace-Id": id } : {};
};

export async function api<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const token = init.auth === false ? null : getToken();
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? "GET",
    headers: {
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...workspaceHeader(),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && init.auth !== false) clearSession();
    // Removed from the active workspace (or a stale id): fall back to the personal one.
    if (res.status === 403 && errorMessage(data) === NOT_MEMBER) setWorkspaceId(null);
    throw new ApiError(res.status, errorMessage(data) ?? `Request failed (${res.status})`);
  }
  return data as T;
}

function errorMessage(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const { error, issues } = data as { error?: unknown; issues?: { path: string; message: string }[] };
  // Validation errors (400) list issues: the first one is the useful message.
  const first = issues?.[0];
  if (first) return first.path ? `${first.path}: ${first.message}` : first.message;
  return typeof error === "string" ? error : undefined;
}

/** Raw-body upload (no multipart): the API keeps the file until a run attaches it. */
export async function uploadFile(file: File): Promise<UploadedFile> {
  const res = await fetch(`${API_URL}/files?name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${getToken() ?? ""}`, ...workspaceHeader() },
    body: file,
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) clearSession();
    throw new ApiError(res.status, `${file.name}: ${errorMessage(data) ?? `upload failed (${res.status})`}`);
  }
  return data as UploadedFile;
}

/** A plain link can't carry the bearer token: fetch the bytes, then save them through a temporary object URL. */
export async function downloadRunFile(runId: string, file: Pick<RunFile, "id" | "name">): Promise<void> {
  const res = await fetch(`${API_URL}/runs/${encodeURIComponent(runId)}/files/${encodeURIComponent(file.id)}`, {
    headers: { Authorization: `Bearer ${getToken() ?? ""}` },
  });
  if (!res.ok) {
    if (res.status === 401) clearSession();
    throw new ApiError(res.status, errorMessage(await res.json().catch(() => null)) ?? `download failed (${res.status})`);
  }
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: file.name.split("/").pop() ?? "file" });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const streamUrl = (runId: string) => `${API_URL}/runs/${encodeURIComponent(runId)}/stream?access_token=${encodeURIComponent(getToken() ?? "")}`;
