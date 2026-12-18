"use client";
// Queries and mutations for the /voice page (feature 24). The API answers with `speech`, read out by the page.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

export type PendingApproval = { n: number; approvalId: string; runId: string; tool: string; task: string; requestedAt: string };
export type VoiceReply = { intent: "start" | "approve" | "deny" | "status" | "empty"; speech: string; runId?: string; approvalId?: string; duplicate?: boolean };
export type VoiceKey = { id: string; name: string; prefix: string; lastUsedAt: string | null; createdAt: string };

export const voiceKeys = { pending: ["voice", "pending"] as const, keys: ["voice", "keys"] as const };

/** Polled: approvals appear while you talk, from runs started anywhere. */
export const usePendingApprovals = () =>
  useQuery({
    queryKey: voiceKeys.pending,
    queryFn: () => api<{ items: PendingApproval[]; canApprove: boolean; speech: string }>("/voice/pending"),
    refetchInterval: 5_000,
  });

export const useVoiceKeys = () => useQuery({ queryKey: voiceKeys.keys, queryFn: () => api<{ items: VoiceKey[] }>("/voice/keys") });

export function useVoiceActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["voice"] });
  return {
    command: useMutation({
      mutationFn: (text: string) => api<VoiceReply>("/voice/command", { method: "POST", body: { text } }),
      onSettled: refresh,
    }),
    decide: useMutation({
      mutationFn: (v: { approvalId: string; approved: boolean }) => api<{ speech: string }>(`/voice/approvals/${v.approvalId}`, { method: "POST", body: { approved: v.approved } }),
      onSettled: refresh,
    }),
    createKey: useMutation({
      mutationFn: (name: string) => api<VoiceKey & { key: string }>("/voice/keys", { method: "POST", body: { name } }),
      onSuccess: refresh,
    }),
    revokeKey: useMutation({ mutationFn: (id: string) => api(`/voice/keys/${id}`, { method: "DELETE" }), onSuccess: refresh }),
  };
}
