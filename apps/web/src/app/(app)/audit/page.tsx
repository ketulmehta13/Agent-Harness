"use client";
// Audit log (feature 18): who did what, when, in the active workspace. Approvers and owners only.
// Filters map 1:1 to GET /audit query params; the list pages with a cursor ("Load more").
import { AUDIT_CATEGORIES, auditLabel, type AuditCategory } from "@harness/shared/audit";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { EmptyState, PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { timeAgo } from "@/lib/format";
import { useActiveWorkspace, useMembers } from "@/hooks/workspaces";
import { api } from "@/lib/api";

type AuditEntry = {
  id: string;
  action: string;
  actorId: string | null;
  actorEmail: string | null;
  actorType: "user" | "system";
  targetType: string | null;
  targetId: string | null;
  runId: string | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
};

type Filters = { category: AuditCategory | "all"; actor: string; runId: string; from: string; to: string };
const EMPTY: Filters = { category: "all", actor: "all", runId: "", from: "", to: "" };
const CATEGORY_LABEL: Record<AuditCategory, string> = { run: "Runs", approval: "Approvals", settings: "Settings", secret: "Secrets", marketplace: "Marketplace", membership: "Members" };

function query(f: Filters, cursor: string) {
  const p = new URLSearchParams({ limit: "50" });
  if (f.category !== "all") p.set("category", f.category);
  if (f.actor !== "all") p.set("actorId", f.actor);
  if (f.runId.trim()) p.set("runId", f.runId.trim());
  // Date inputs are local days: from the start of the first to the end of the last.
  if (f.from) p.set("from", new Date(`${f.from}T00:00:00`).toISOString());
  if (f.to) p.set("to", new Date(`${f.to}T23:59:59.999`).toISOString());
  if (cursor) p.set("cursor", cursor);
  return `/audit?${p}`;
}

/** One short line of what changed, from the row's non-secret details. */
function detail(e: AuditEntry): string {
  const m = e.meta ?? {};
  const s = (k: string) => (m[k] === undefined || m[k] === null ? "" : String(m[k]));
  switch (e.action) {
    case "approval.decide":
      return `${m.approved ? "Approved" : "Rejected"} ${s("tool")} (via ${s("via")})`;
    case "approval.resolve":
      return `${s("tool")}: ${s("outcome").toLowerCase().replace("_", " ")}`;
    case "approval.request":
    case "approval.undelivered":
      return s("tool");
    case "member.role":
      return `${s("email")}: ${s("from")} → ${s("to")}`;
    case "member.remove":
    case "member.leave":
      return s("email");
    case "invite.create":
      return `${s("email")} as ${s("role")}`;
    case "invite.accept":
      return `as ${s("role")}`;
    case "secret.set":
    case "secret.delete":
    case "llm_key.set":
    case "llm_key.delete":
      return e.targetId ?? "";
    case "secret.use":
      return `${(m.names as string[] | undefined)?.join(", ") ?? ""}${m.refused ? ` (refused: ${((m.missing as string[] | undefined) ?? []).join(", ")} not set)` : ""}`;
    case "run.start":
      return `${s("source")}: ${s("task")}`;
    case "budget.update":
      return m.dailyBudgetUsd === null ? "no limit" : `$${s("dailyBudgetUsd")} a day`;
    default:
      return s("name") || s("email") || "";
  }
}

export default function AuditPage() {
  const { active, isLoading, can } = useActiveWorkspace();
  const allowed = can("approver");
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const members = useMembers(allowed ? active?.id : undefined);
  const log = useInfiniteQuery({
    queryKey: ["audit", active?.id ?? "", filters],
    initialPageParam: "",
    queryFn: ({ pageParam }) => api<{ items: AuditEntry[]; nextCursor: string | null }>(query(filters, pageParam)),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: Boolean(active) && allowed,
  });
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setFilters((f) => ({ ...f, [k]: v }));
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = JSON.stringify(filters) !== JSON.stringify(EMPTY);

  if (isLoading) return <Skeleton className="h-64" />;
  if (!active) return <p className="py-20 text-center text-muted-foreground">Couldn&apos;t load your workspaces.</p>;
  if (!allowed) {
    return (
      <>
        <PageHeader title="Audit log" description={active.name} />
        <EmptyState icon={<ScrollText className="size-5" />} title="Approvers and owners only" description="The audit log shows who answered approvals and who changed settings, secrets and members." />
      </>
    );
  }

  return (
    <>
      <PageHeader title="Audit log" description={`Who did what in ${active.name}. Entries can't be edited or deleted.`} />
      <form className="surface mb-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5" onSubmit={(e) => e.preventDefault()} aria-label="Filters">
        <div className="space-y-1.5">
          <Label htmlFor="audit-category">Type</Label>
          <Select value={filters.category} onValueChange={(v) => set("category", v as Filters["category"])}>
            <SelectTrigger id="audit-category" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Everything</SelectItem>
              {AUDIT_CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {CATEGORY_LABEL[c]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="audit-actor">Who</Label>
          <Select value={filters.actor} onValueChange={(v) => set("actor", v)}>
            <SelectTrigger id="audit-actor" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Anyone</SelectItem>
              <SelectItem value="system">Harness (automatic)</SelectItem>
              {members.data?.items.map((m) => (
                <SelectItem key={m.userId} value={m.userId}>
                  {m.email}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="audit-run">Run ID</Label>
          <Input id="audit-run" value={filters.runId} onChange={(e) => set("runId", e.target.value)} placeholder="Any run" spellCheck={false} className="font-mono" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="audit-from">From</Label>
          <Input id="audit-from" type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => set("from", e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="audit-to">To</Label>
          <Input id="audit-to" type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => set("to", e.target.value)} />
        </div>
        {filtered && (
          <div className="sm:col-span-2 lg:col-span-5">
            <Button type="button" variant="ghost" size="sm" onClick={() => setFilters(EMPTY)}>
              Clear filters
            </Button>
          </div>
        )}
      </form>

      {log.isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : log.error ? (
        <p className="py-10 text-center text-muted-foreground">Couldn&apos;t load the audit log: {log.error.message}</p>
      ) : !items.length ? (
        <EmptyState
          icon={<ScrollText className="size-5" />}
          title={filtered ? "Nothing matches these filters" : "Nothing recorded yet"}
          description={filtered ? "Try a wider date range or another type." : "Runs, approvals and changes to settings, secrets and members will show up here."}
        />
      ) : (
        <div className="surface overflow-hidden animate-in-up">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead className="hidden sm:table-cell">Who</TableHead>
                <TableHead className="w-full">What</TableHead>
                <TableHead className="hidden md:table-cell">Run</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground" title={new Date(e.createdAt).toISOString()}>
                    {/* Phones: relative time, so "What" keeps the width; the exact time is in the tooltip. */}
                    <span className="sm:hidden">{timeAgo(e.createdAt)}</span>
                    <span className="hidden sm:inline">{new Date(e.createdAt).toLocaleString()}</span>
                  </TableCell>
                  <TableCell className="hidden max-w-48 truncate text-sm sm:table-cell">
                    {e.actorType === "system" ? <span className="text-muted-foreground">Harness</span> : (e.actorEmail ?? e.actorId)}
                  </TableCell>
                  <TableCell className="max-w-0">
                    <span className="block font-medium">{auditLabel(e.action)}</span>
                    <span className="block truncate text-xs text-muted-foreground" title={detail(e)}>
                      {detail(e)}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground sm:hidden">
                      {e.actorType === "system" ? "Harness" : (e.actorEmail ?? e.actorId)}
                    </span>
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap md:table-cell">
                    {e.runId ? (
                      <Link href={`/runs/${e.runId}`} className="font-mono text-xs text-primary hover:underline">
                        {e.runId.slice(0, 12)}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {log.hasNextPage && (
            <div className="border-t p-3 text-center">
              <Button variant="outline" size="sm" onClick={() => void log.fetchNextPage()} disabled={log.isFetchingNextPage}>
                {log.isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
