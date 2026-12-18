"use client";
// The run tree (feature 22): helpers this run started, grouped per parallel fan-out, or the run this helper works for.
// Polled while the parent is active: helpers start and finish while the parent's own stream shows only messages.
import type { RunStatus } from "@harness/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpLeft, Network } from "lucide-react";
import Link from "next/link";
import { StatusDot, StatusLabel } from "@/components/status";
import { api } from "@/lib/api";
import { formatCost, plural } from "@/lib/format";

type Helper = { id: string; task: string; status: RunStatus; costUsd: number; steps: number; group: string | null };
type Tree = { parent: { id: string; task: string; status: RunStatus } | null; items: Helper[] };

/** The helper's own task, without the note the parallel fan-out adds for it. */
const title = (task: string) => task.replace(/\n\n\(You are helper \d+ of \d+[\s\S]*$/, "").split("\n")[0]!.slice(0, 160);

export function RunTree({ runId, live }: { runId: string; live: boolean }) {
  const tree = useQuery({
    queryKey: ["run", runId, "helpers"],
    queryFn: () => api<Tree>(`/runs/${encodeURIComponent(runId)}/helpers`),
    refetchInterval: live ? 3_000 : false,
  });
  const t = tree.data;
  if (!t || (!t.parent && !t.items.length)) return null; // most runs have no tree: show nothing, not an empty card

  if (t.parent) {
    return (
      <Link href={`/runs/${t.parent.id}`} className="surface flex items-center gap-2 p-3 text-sm transition-colors hover:bg-muted/50">
        <ArrowUpLeft className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="text-muted-foreground">Helper of</span>
        <StatusDot status={t.parent.status} />
        <span className="min-w-0 truncate font-medium">{title(t.parent.task)}</span>
      </Link>
    );
  }

  // Consecutive helpers of one fan-out share a group: shown as one branch.
  const groups: { key: string | null; items: Helper[] }[] = [];
  for (const h of t.items) {
    const last = groups.at(-1);
    if (last && h.group !== null && last.key === h.group) last.items.push(h);
    else groups.push({ key: h.group, items: [h] });
  }
  const done = t.items.filter((h) => h.status === "COMPLETED").length;

  return (
    <section aria-label="Helpers" className="surface p-4" data-testid="run-tree">
      <h2 className="mb-3 flex items-center gap-2 text-[15px] font-semibold">
        <Network className="size-4 text-primary" aria-hidden />
        Helpers
        <span className="text-xs font-normal text-muted-foreground">
          {done}/{t.items.length} completed
        </span>
      </h2>
      <ul className="space-y-3">
        {groups.map((g, gi) => (
          <li key={`${g.key ?? "single"}-${gi}`}>
            {g.key !== null && <p className="mb-1.5 text-xs text-muted-foreground">In parallel ({g.items.length})</p>}
            <ul className={g.key !== null ? "space-y-1 border-l-2 border-border pl-3" : "space-y-1"}>
              {g.items.map((h) => (
                <li key={h.id}>
                  <Link href={`/runs/${h.id}`} className="flex items-center gap-3 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-muted/60">
                    <span className="min-w-0 flex-1 truncate">{title(h.task)}</span>
                    <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{plural(h.steps, "step")}</span>
                    <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">{formatCost(h.costUsd)}</span>
                    <span className="shrink-0 text-xs">
                      <StatusLabel status={h.status} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
