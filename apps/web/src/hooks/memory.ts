"use client";
// Queries and mutations for /memory: facts, the log (paged) and skills.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

export type MemoryFact = { id: string; text: string; runId: string | null; createdAt: string; updatedAt: string };
export type MemoryEvent = { id: string; text: string; runId: string | null; occurredAt: string };
export type SkillEntry = { name: string; description: string; source: "builtin" | "user" };
export type Skill = SkillEntry & { body: string };
export type SkillInput = { name: string; description: string; body: string };

const qs = (q: string, extra: Record<string, string> = {}) => {
  const p = new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), ...extra }).toString();
  return p ? `?${p}` : "";
};

export const memoryKeys = {
  all: ["memory"] as const,
  facts: (q: string) => ["memory", "facts", q] as const,
  log: (q: string) => ["memory", "log", q] as const,
  skills: (q: string) => ["memory", "skills", q] as const,
  skill: (name: string) => ["memory", "skill", name] as const,
};

export const useFacts = (q: string) =>
  useQuery({ queryKey: memoryKeys.facts(q), queryFn: () => api<{ items: MemoryFact[]; usedChars: number; capChars: number }>(`/memory/facts${qs(q)}`) });

export const useMemoryLog = (q: string) =>
  useInfiniteQuery({
    queryKey: memoryKeys.log(q),
    initialPageParam: "",
    queryFn: ({ pageParam }) => api<{ items: MemoryEvent[]; nextCursor: string | null }>(`/memory/log${qs(q, { limit: "30", ...(pageParam ? { cursor: pageParam } : {}) })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export const useSkills = (q: string) => useQuery({ queryKey: memoryKeys.skills(q), queryFn: () => api<{ items: SkillEntry[] }>(`/memory/skills${qs(q)}`) });

export const useSkill = (name: string | null) =>
  useQuery({ queryKey: memoryKeys.skill(name ?? ""), queryFn: () => api<Skill>(`/memory/skills/${encodeURIComponent(name!)}`), enabled: Boolean(name) });

/** A mutation that refreshes all memory lists afterwards (they are small). */
function useAction<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: memoryKeys.all }) });
}

export function useMemoryActions() {
  return {
    addFact: useAction((text: string) => api("/memory/facts", { method: "POST", body: { text } })),
    editFact: useAction((v: { id: string; text: string }) => api(`/memory/facts/${v.id}`, { method: "PATCH", body: { text: v.text } })),
    deleteFact: useAction((id: string) => api(`/memory/facts/${id}`, { method: "DELETE" })),
    addEvent: useAction((text: string) => api("/memory/log", { method: "POST", body: { text } })),
    editEvent: useAction((v: { id: string; text: string }) => api(`/memory/log/${v.id}`, { method: "PATCH", body: { text: v.text } })),
    deleteEvent: useAction((id: string) => api(`/memory/log/${id}`, { method: "DELETE" })),
    addSkill: useAction((s: SkillInput) => api("/memory/skills", { method: "POST", body: s })),
    editSkill: useAction(({ name, ...body }: SkillInput) => api(`/memory/skills/${encodeURIComponent(name)}`, { method: "PATCH", body })),
    deleteSkill: useAction((name: string) => api(`/memory/skills/${encodeURIComponent(name)}`, { method: "DELETE" })),
  };
}

/** Learning by demonstration: a skill draft from a finished run (only fetched when the dialog opens). */
export type SkillDraft = SkillInput & { nameTaken: boolean };
export const useSkillDraft = (runId: string, enabled: boolean) =>
  useQuery({ queryKey: ["run", runId, "skill-draft"], queryFn: () => api<SkillDraft>(`/runs/${encodeURIComponent(runId)}/skill-draft`), enabled, staleTime: 0, gcTime: 0 });

/** Saved skills that match a task being typed (the worker tells the agent about the same ones). */
export const useSkillSuggestions = (task: string) => {
  const t = task.trim();
  return useQuery({
    queryKey: ["memory", "suggest", t],
    queryFn: async () => (await api<{ items: SkillEntry[] }>(`/memory/skills/suggest?task=${encodeURIComponent(t.slice(0, 2000))}`)).items,
    enabled: t.length >= 8,
    staleTime: 30_000,
  });
};
