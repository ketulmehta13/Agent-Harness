"use client";
import type { RunStatus } from "@harness/shared";
import { ArrowLeft, Copy, Square } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatCost } from "@/lib/format";
import type { StreamState } from "@/hooks/use-run-stream";
import { Pill, StatusLabel } from "../status";

type Props = {
  id: string;
  task: string;
  status: RunStatus;
  model?: string | undefined;
  agentName?: string | undefined;
  costUsd: number;
  step: number;
  maxSteps: number;
  source: string;
  stream: StreamState;
  canCancel: boolean;
  cancelling: boolean;
  onCancel: () => void;
  /** Extra buttons (Fork, Replay). */
  actions?: React.ReactNode;
  /** This run is a fork / replay of another. */
  forkOf?: { runId: string; step: number | null } | undefined;
};

export function RunHeader(p: Props) {
  return (
    <header className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="icon-sm" asChild aria-label="Back to runs">
          <Link href="/runs">
            <ArrowLeft className="size-4" />
          </Link>
        </Button>
        <button
          type="button"
          onClick={() => void navigator.clipboard.writeText(p.id).then(() => toast.success("Run id copied"))}
          className="group inline-flex min-w-0 items-center gap-1.5 font-mono text-sm text-muted-foreground hover:text-foreground"
          title="Copy run id"
        >
          <span className="truncate">{p.id}</span>
          <Copy className="size-3.5 opacity-0 transition-opacity group-hover:opacity-100" />
        </button>
        <div className="ml-auto flex items-center gap-2">
          {p.actions}
          {p.canCancel && (
            <Button variant="outline" size="sm" onClick={p.onCancel} disabled={p.cancelling}>
              <Square className="size-3.5" />
              Cancel
            </Button>
          )}
        </div>
      </div>
      <h1 className="line-clamp-2 text-lg font-semibold tracking-tight sm:text-xl">{p.task}</h1>
      <dl className="flex flex-wrap items-center gap-x-5 gap-y-2 text-muted-foreground">
        <div className="text-foreground">
          <StatusLabel status={p.status} />
        </div>
        <Meta label="Model" value={<span className="font-mono text-foreground">{p.model ?? "provider default"}</span>} />
        <Meta label="Cost" value={<span className="text-foreground">{formatCost(p.costUsd)}</span>} />
        <Meta label="Step" value={<span className="text-foreground">{p.step} / {p.maxSteps}</span>} />
        {p.agentName && <Meta label="Agent" value={<span className="text-foreground">{p.agentName}</span>} />}
        <Pill>{p.source}</Pill>
        {p.forkOf && (
          <Meta
            label={p.forkOf.step ? "Forked from" : "Replay of"}
            value={
              <Link href={`/runs/${p.forkOf.runId}`} className="font-mono text-foreground underline-offset-4 hover:underline">
                {p.forkOf.runId.slice(0, 10)}…{p.forkOf.step ? ` at step ${p.forkOf.step}` : ""}
              </Link>
            }
          />
        )}
        {p.stream !== "closed" && (
          <span className="inline-flex items-center gap-1.5 text-xs">
            <span className={p.stream === "open" ? "size-1.5 rounded-full bg-success" : "size-1.5 animate-pulse rounded-full bg-warning"} />
            {p.stream === "open" ? "Live" : "Reconnecting…"}
          </span>
        )}
      </dl>
    </header>
  );
}

function Meta({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <dt className="text-xs">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
