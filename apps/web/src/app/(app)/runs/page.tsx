"use client";
import type { RunStatus } from "@harness/shared";
import { PlayCircle } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { EmptyState, PageHeader } from "@/components/page-header";
import { NewRunDialog } from "@/components/runs/new-run-dialog";
import { UsageCard } from "@/components/runs/usage-card";
import { TemplateGallery } from "@/components/templates/template-gallery";
import { Pill, StatusLabel } from "@/components/status";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAgents, useRuns } from "@/hooks/queries";
import { useActiveWorkspace } from "@/hooks/workspaces";
import { formatCost, timeAgo } from "@/lib/format";

const STATUSES: RunStatus[] = ["RUNNING", "WAITING_APPROVAL", "TAKEN_OVER", "IDLE", "COMPLETED", "FAILED", "CANCELLED"];
const ALL = "__all";

export default function RunsPage() {
  // useSearchParams needs a Suspense boundary in the App Router.
  return (
    <Suspense>
      <Runs />
    </Suspense>
  );
}

function Runs() {
  const router = useRouter();
  const params = useSearchParams();
  const [status, setStatus] = useState(ALL);
  const [agentId, setAgentId] = useState(ALL);
  const [newOpen, setNewOpen] = useState(params.get("new") === "1");
  // Viewers can read runs but not start them (feature 16); the API refuses anyway.
  const canStart = useActiveWorkspace().can("member");
  const agents = useAgents();
  const runs = useRuns({ ...(status !== ALL ? { status } : {}), ...(agentId !== ALL ? { agentId } : {}) });
  const agentName = (id: string | null) => (id ? (agents.data?.find((a) => a.id === id)?.name ?? "—") : "Default");
  const filtered = status !== ALL || agentId !== ALL;

  return (
    <>
      <PageHeader title="Runs" description="Every agent run, live and past." actions={canStart ? <NewRunDialog open={newOpen} onOpenChange={setNewOpen} /> : <span className="text-xs text-muted-foreground">View only: ask an owner for the member role to start runs</span>} />
      <UsageCard />
      <div className="mb-4 grid grid-cols-2 gap-2 sm:flex">
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-full sm:w-44" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All statuses</SelectItem>
            {STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                <StatusLabel status={s} />
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={agentId} onValueChange={setAgentId}>
          <SelectTrigger className="w-full sm:w-44" aria-label="Filter by agent">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All agents</SelectItem>
            {agents.data?.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {runs.isLoading ? (
        <div className="surface space-y-2 p-4">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : runs.error ? (
        <p className="py-10 text-center text-muted-foreground">Couldn&apos;t load runs: {runs.error.message}</p>
      ) : !runs.data?.items.length && filtered ? (
        <EmptyState icon={<PlayCircle className="size-5" />} title="No runs match these filters" description="Try another status or agent." />
      ) : !runs.data?.items.length ? (
        <div className="space-y-4">
          <EmptyState
            icon={<PlayCircle className="size-5" />}
            title="No runs yet"
            description="Pick a template below to start one with a working example, or press New run and describe your own task."
          />
          <section aria-labelledby="quick-start" className="space-y-3">
            <h2 id="quick-start" className="text-sm font-semibold">
              Start from a template
            </h2>
            <TemplateGallery compact />
          </section>
        </div>
      ) : (
        <div className="surface overflow-hidden animate-in-up">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Status</TableHead>
                <TableHead className="w-full">Task</TableHead>
                <TableHead className="hidden md:table-cell">Agent</TableHead>
                <TableHead className="hidden sm:table-cell">Source</TableHead>
                <TableHead className="hidden text-right lg:table-cell">Steps</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Cost</TableHead>
                <TableHead className="text-right">Started</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runs.data.items.map((r) => (
                <TableRow key={r.id} className="cursor-pointer" onClick={() => router.push(`/runs/${r.id}`)}>
                  <TableCell>
                    <StatusLabel status={r.status} />
                  </TableCell>
                  <TableCell className="max-w-0">
                    <a href={`/runs/${r.id}`} onClick={(e) => e.preventDefault()} className="block truncate">
                      {r.task}
                    </a>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">{agentName(r.agentId)}</TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <Pill>{r.source}</Pill>
                  </TableCell>
                  <TableCell className="hidden text-right lg:table-cell">{r.stepCount ?? "—"}</TableCell>
                  <TableCell className="hidden text-right sm:table-cell">{formatCost(r.costUsd)}</TableCell>
                  <TableCell className="text-right whitespace-nowrap text-muted-foreground">{timeAgo(r.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
