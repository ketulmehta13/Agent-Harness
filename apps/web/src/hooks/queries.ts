// Server state: every API read and write the dashboard does, as TanStack Query hooks.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TaskTemplate } from "@harness/shared";
import { isActive } from "@/lib/run-live";
import { api, ApiError, type Agent, type AgentInput, type InboxMessage, type Me, type Run, type RunDetail, type Schedule, type BudgetStatus, type UsageReport, type NotificationSettings, type TelegramLink, type Connector, type ConnectorInput, type ConnectorPreset, type DiscoveredTool, type RunFile, type LlmKeys, type LlmKeyProvider } from "@/lib/api";

export const keys = {
  me: ["me"] as const,
  runs: (filters: object) => ["runs", filters] as const,
  run: (id: string) => ["run", id] as const,
  runFiles: (id: string) => ["run", id, "files"] as const,
  agents: ["agents"] as const,
  schedules: ["schedules"] as const,
  messages: ["messages"] as const,
  usage: ["usage"] as const,
  notifications: ["notifications"] as const,
  llmKeys: ["llm-keys"] as const,
  templates: ["templates"] as const,
  connectors: ["connectors"] as const,
};

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: () => api<Me>("/me") });

export type RunFilters = { status?: string; agentId?: string };
export function useRuns(filters: RunFilters) {
  const qs = new URLSearchParams({ limit: "50", ...filters }).toString();
  return useQuery({
    queryKey: keys.runs(filters),
    queryFn: () => api<{ items: Run[]; nextCursor: string | null }>(`/runs?${qs}`),
    // Statuses change while you look at the list; the run page has the live stream.
    refetchInterval: 5_000,
  });
}

/**
 * The worker writes the run row in its first activity, a moment after POST /runs answers. Opening the run
 * page in that gap (or while the worker is busy) gets a 404, so keep asking for ~15 s before "not found".
 */
export const useRun = (id: string) =>
  useQuery({
    queryKey: keys.run(id),
    queryFn: () => api<RunDetail>(`/runs/${encodeURIComponent(id)}`),
    retry: (n, err) => (err instanceof ApiError && err.status === 404 ? n < 15 : !(err instanceof ApiError && err.status < 500) && n < 2),
    retryDelay: 1_000,
    // Live updates come over SSE; this slow re-read is the safety net for an event the stream lost.
    refetchInterval: (q) => (q.state.data && isActive(q.state.data.status) ? 10_000 : false),
  });

/** A run's attached and produced files. Polled while the run is active: outputs are saved at each answer and at the end. */
export const useRunFiles = (id: string, live: boolean) =>
  useQuery({
    queryKey: keys.runFiles(id),
    queryFn: () => api<{ items: RunFile[] }>(`/runs/${encodeURIComponent(id)}/files`),
    refetchInterval: live ? 5_000 : false,
  });

export function useStartRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { task?: string; template?: { id: string; values: Record<string, string> }; agentId?: string; threadId?: string; files?: string[]; desktop?: boolean }) =>
      api<{ runId: string }>("/runs", { method: "POST", body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["runs"] }),
    // A 402 (over budget) changes what the spend card should say.
    onError: () => qc.invalidateQueries({ queryKey: keys.usage }),
  });
}

/** A template as the gallery gets it: custom = the workspace made it (so it can be published or deleted). */
export type GalleryTemplate = TaskTemplate & { custom?: boolean };

/** The template gallery; built-ins change only with a deploy, so no polling. */
export const useTemplates = () =>
  useQuery({ queryKey: keys.templates, queryFn: async () => (await api<{ items: GalleryTemplate[] }>("/templates")).items, staleTime: 5 * 60_000 });

export const useConnectors = () =>
  useQuery({ queryKey: keys.connectors, queryFn: () => api<{ items: Connector[]; presets: ConnectorPreset[] }>("/connectors") });

export function useConnectorActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: keys.connectors });
  return {
    save: useMutation({
      mutationFn: ({ id, ...body }: Partial<ConnectorInput> & { id?: string }) =>
        id ? api<Connector>(`/connectors/${id}`, { method: "PATCH", body }) : api<Connector>("/connectors", { method: "POST", body }),
      onSuccess: refresh,
    }),
    remove: useMutation({ mutationFn: (id: string) => api(`/connectors/${id}`, { method: "DELETE" }), onSuccess: refresh }),
    discover: useMutation({
      mutationFn: (body: { url: string; authEnv: string | null }) => api<{ tools: DiscoveredTool[] }>("/connectors/discover", { method: "POST", body }),
    }),
  };
}

/** Spend and budget; polled while runs spend in the background. */
export const useUsage = () => useQuery({ queryKey: keys.usage, queryFn: () => api<UsageReport>("/usage"), refetchInterval: 15_000 });

export function useSetBudget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (dailyBudgetUsd: number | null) => api<{ today: BudgetStatus }>("/usage/budget", { method: "PUT", body: { dailyBudgetUsd } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.usage }),
  });
}

/** poll: while a Telegram link code is out, so "Linked" shows as soon as the bot gets /start. */
export const useNotifications = (poll = false) =>
  useQuery({ queryKey: keys.notifications, queryFn: () => api<NotificationSettings>("/me/notifications"), refetchInterval: poll ? 3_000 : false });

export function useNotificationActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: keys.notifications });
  return {
    setEmail: useMutation({ mutationFn: (email: boolean) => api("/me/notifications", { method: "PUT", body: { email } }), onSuccess: refresh }),
    link: useMutation({ mutationFn: () => api<TelegramLink>("/me/telegram/link", { method: "POST" }) }),
    unlink: useMutation({ mutationFn: () => api("/me/telegram", { method: "DELETE" }), onSuccess: refresh }),
    refresh,
  };
}

export const useLlmKeys = () => useQuery({ queryKey: keys.llmKeys, queryFn: () => api<LlmKeys>("/me/llm-keys") });

export function useLlmKeyActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: keys.llmKeys });
  return {
    save: useMutation({
      mutationFn: ({ provider, key }: { provider: LlmKeyProvider; key: string }) => api(`/me/llm-keys/${provider}`, { method: "PUT", body: { key } }),
      onSuccess: refresh,
    }),
    remove: useMutation({ mutationFn: (provider: LlmKeyProvider) => api(`/me/llm-keys/${provider}`, { method: "DELETE" }), onSuccess: refresh }),
  };
}

export function useRunActions(id: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: keys.run(id) });
  return {
    cancel: useMutation({ mutationFn: () => api(`/runs/${id}/cancel`, { method: "POST" }), onSuccess: refresh }),
    message: useMutation({ mutationFn: (text: string) => api(`/runs/${id}/messages`, { method: "POST", body: { text } }) }),
    takeOver: useMutation({ mutationFn: () => api(`/runs/${id}/takeover`, { method: "POST" }), onSuccess: refresh }),
    handBack: useMutation({ mutationFn: () => api(`/runs/${id}/handback`, { method: "POST" }), onSuccess: refresh }),
    fork: useMutation({
      mutationFn: (body: { fromStep: number; task?: string }) => api<{ runId: string }>(`/runs/${id}/fork`, { method: "POST", body }),
      onSuccess: () => qc.invalidateQueries({ queryKey: ["runs"] }),
    }),
    replay: useMutation({
      mutationFn: () => api<{ runId: string }>(`/runs/${id}/replay`, { method: "POST", body: {} }),
      onSuccess: () => qc.invalidateQueries({ queryKey: ["runs"] }),
    }),
    decide: useMutation({
      mutationFn: (v: { approvalId: string; approved: boolean }) => api(`/runs/${id}/approvals/${v.approvalId}`, { method: "POST", body: { approved: v.approved } }),
      onSuccess: refresh,
    }),
  };
}

export const useAgents = () => useQuery({ queryKey: keys.agents, queryFn: async () => (await api<{ items: Agent[] }>("/agents")).items });

export function useSaveAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: AgentInput & { id?: string }) =>
      id ? api<Agent>(`/agents/${id}`, { method: "PATCH", body }) : api<Agent>("/agents", { method: "POST", body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.agents }),
  });
}

export const useInbox = () =>
  useQuery({
    queryKey: keys.messages,
    queryFn: () => api<{ items: InboxMessage[]; nextCursor: string | null }>("/messages?limit=50"),
    // Routines send while nobody watches; a slow poll is enough to see new ones arrive.
    refetchInterval: 15_000,
  });

export const useSchedules = () => useQuery({ queryKey: keys.schedules, queryFn: () => api<{ items: Schedule[] }>("/schedules") });

export function useScheduleActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: keys.schedules });
  return {
    create: useMutation({
      mutationFn: (body: { task: string; agentId?: string; cron?: string; intervalSeconds?: number }) => api<{ id: string }>("/schedules", { method: "POST", body }),
      onSuccess: refresh,
    }),
    remove: useMutation({ mutationFn: (id: string) => api(`/schedules/${id}`, { method: "DELETE" }), onSuccess: refresh }),
  };
}
