// Marketplace (feature 20): browse, publish, copy and rate shared agents and templates.
import type { ListingKind } from "@harness/shared/marketplace";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { keys } from "@/hooks/queries";
import { api } from "@/lib/api";

export type ListingCard = {
  id: string;
  kind: ListingKind;
  name: string;
  description: string;
  latestVersion: string;
  copies: number;
  rating: number | null;
  ratingCount: number;
  unlisted: boolean;
  mine: boolean;
  sourceId: string | null;
  updatedAt: string;
};
export type ListingDetail = ListingCard & {
  snapshot: Record<string, unknown> | null;
  versions: { version: string; notes: string; createdAt: string }[];
  myRating: number | null;
};
export type Browse = { q: string; kind: ListingKind | "all"; sort: "popular" | "new"; mine: boolean };

const mk = {
  all: ["marketplace"] as const,
  list: (b: Browse, page: number) => ["marketplace", "list", b, page] as const,
  one: (id: string) => ["marketplace", "one", id] as const,
};

export function useListings(b: Browse, page: number) {
  const p = new URLSearchParams({ sort: b.sort, page: String(page), limit: "24" });
  if (b.q.trim()) p.set("q", b.q.trim());
  if (b.kind !== "all") p.set("kind", b.kind);
  if (b.mine) p.set("mine", "true");
  return useQuery({ queryKey: mk.list(b, page), queryFn: () => api<{ items: ListingCard[]; hasMore: boolean }>(`/marketplace?${p}`) });
}

export const useListing = (id: string | null) =>
  useQuery({ queryKey: mk.one(id ?? ""), queryFn: () => api<ListingDetail>(`/marketplace/${encodeURIComponent(id!)}`), enabled: !!id });

/** My listings, to find an item's current version before publishing a new one. */
export const useMyListings = (enabled: boolean) =>
  useQuery({ queryKey: ["marketplace", "mine"], queryFn: async () => (await api<{ items: ListingCard[] }>("/marketplace?mine=true&limit=48")).items, enabled });

export function useMarketplaceActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: mk.all });
  return {
    publish: useMutation({
      mutationFn: (body: { kind: ListingKind; sourceId: string; version: string; description: string; notes: string }) =>
        api<ListingCard>("/marketplace", { method: "POST", body }),
      onSuccess: refresh,
    }),
    unpublish: useMutation({ mutationFn: (id: string) => api(`/marketplace/${encodeURIComponent(id)}`, { method: "DELETE" }), onSuccess: refresh }),
    copy: useMutation({
      mutationFn: ({ id, version }: { id: string; version?: string }) =>
        api<{ kind: ListingKind; id: string; version: string }>(`/marketplace/${encodeURIComponent(id)}/copy`, { method: "POST", body: version ? { version } : {} }),
      onSuccess: (r) => {
        refresh();
        // The copy lands in the agents or templates list.
        qc.invalidateQueries({ queryKey: r.kind === "agent" ? keys.agents : keys.templates });
      },
    }),
    rate: useMutation({
      mutationFn: ({ id, stars }: { id: string; stars: number }) => api(`/marketplace/${encodeURIComponent(id)}/rating`, { method: "PUT", body: { stars } }),
      onSuccess: refresh,
    }),
  };
}

export function useTemplateActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: keys.templates });
  return {
    create: useMutation({
      mutationFn: (body: { title: string; description: string; prompt: string }) => api<{ id: string }>("/templates", { method: "POST", body }),
      onSuccess: refresh,
    }),
    remove: useMutation({ mutationFn: (id: string) => api(`/templates/${encodeURIComponent(id)}`, { method: "DELETE" }), onSuccess: refresh }),
  };
}
