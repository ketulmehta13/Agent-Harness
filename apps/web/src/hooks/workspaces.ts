"use client";
// Workspaces (feature 16): the list for the switcher, the active one and the caller's role in it,
// members and invites for the workspace page, and accepting an invite link.
import { roleAtLeast, type Role } from "@harness/shared/workspace";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Invite, type InvitePreview, type Member, type Workspace } from "@/lib/api";
import { setWorkspaceId, useWorkspaceId } from "@/lib/workspace-store";

export const wsKeys = {
  list: ["workspaces"] as const,
  members: (id: string) => ["workspaces", id, "members"] as const,
  invites: (id: string) => ["workspaces", id, "invites"] as const,
  invite: (token: string) => ["invite", token] as const,
};

export const useWorkspaces = () => useQuery({ queryKey: wsKeys.list, queryFn: () => api<{ items: Workspace[] }>("/workspaces") });

/** The active workspace (stored id, else the personal one) and what the caller may do in it. */
export function useActiveWorkspace() {
  const id = useWorkspaceId();
  const list = useWorkspaces();
  const items = list.data?.items ?? [];
  const active = items.find((w) => w.id === id) ?? items.find((w) => w.personal) ?? null;
  return {
    active,
    isLoading: list.isLoading,
    /** While loading, allow: the API checks anyway, and hiding buttons for a moment would flicker. */
    can: (min: Role) => (active ? roleAtLeast(active.role, min) : list.isLoading),
  };
}

/** Switches workspace: every cached query belongs to the old one, so all of them refetch. */
export function useSwitchWorkspace() {
  const qc = useQueryClient();
  return (ws: Workspace) => {
    setWorkspaceId(ws.personal ? null : ws.id);
    void qc.invalidateQueries();
  };
}

export const useMembers = (id: string | undefined) =>
  useQuery({ queryKey: wsKeys.members(id ?? ""), queryFn: () => api<{ items: Member[] }>(`/workspaces/${id}/members`), enabled: Boolean(id) });

export const useInvites = (id: string | undefined, enabled: boolean) =>
  useQuery({ queryKey: wsKeys.invites(id ?? ""), queryFn: () => api<{ items: Invite[] }>(`/workspaces/${id}/invites`), enabled: Boolean(id) && enabled });

export const useInvitePreview = (token: string) => useQuery({ queryKey: wsKeys.invite(token), queryFn: () => api<InvitePreview>(`/invites/${token}`), retry: false });

export function useWorkspaceActions(id?: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: wsKeys.list });
  return {
    create: useMutation({ mutationFn: (name: string) => api<Workspace>("/workspaces", { method: "POST", body: { name } }), onSuccess: refresh }),
    rename: useMutation({ mutationFn: (name: string) => api(`/workspaces/${id}`, { method: "PATCH", body: { name } }), onSuccess: refresh }),
    setRole: useMutation({
      mutationFn: ({ userId, role }: { userId: string; role: Role }) => api(`/workspaces/${id}/members/${userId}`, { method: "PATCH", body: { role } }),
      onSuccess: () => qc.invalidateQueries({ queryKey: ["workspaces"] }),
    }),
    remove: useMutation({
      mutationFn: (userId: string) => api(`/workspaces/${id}/members/${userId}`, { method: "DELETE" }),
      onSuccess: () => qc.invalidateQueries({ queryKey: ["workspaces"] }),
    }),
    invite: useMutation({
      mutationFn: (body: { email: string; role: Role }) => api<{ invite: Invite; url: string }>(`/workspaces/${id}/invites`, { method: "POST", body }),
      onSuccess: () => qc.invalidateQueries({ queryKey: wsKeys.invites(id ?? "") }),
    }),
    revoke: useMutation({
      mutationFn: (inviteId: string) => api(`/workspaces/${id}/invites/${inviteId}`, { method: "DELETE" }),
      onSuccess: () => qc.invalidateQueries({ queryKey: wsKeys.invites(id ?? "") }),
    }),
  };
}

export function useAcceptInvite(token: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ workspace: { id: string; name: string }; role: Role }>(`/invites/${token}/accept`, { method: "POST" }),
    onSuccess: (r) => {
      setWorkspaceId(r.workspace.id);
      void qc.invalidateQueries();
    },
  });
}
