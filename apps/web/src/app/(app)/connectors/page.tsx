"use client";
// Connectors: MCP servers whose tools agents can call. GitHub ships as a one-click preset.
import { Plug, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConnectorSheet, type SheetTarget } from "@/components/connectors/connector-sheet";
import { EmptyState, PageHeader } from "@/components/page-header";
import { Pill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { useAgents, useConnectorActions, useConnectors } from "@/hooks/queries";
import type { Connector } from "@/lib/api";
import { plural } from "@/lib/format";

const RISK_LABEL = { safe: "no checks", review: "reviewed", irreversible: "needs approval" } as const;

export default function ConnectorsPage() {
  const q = useConnectors();
  const agents = useAgents();
  const { save, remove } = useConnectorActions();
  const [target, setTarget] = useState<SheetTarget | null>(null);
  const agentName = (id: string | null) => (id ? (agents.data?.find((a) => a.id === id)?.name ?? "an agent") : null);
  const unused = q.data?.presets.filter((p) => !q.data.items.some((c) => c.name === p.name)) ?? [];

  const toggle = (c: Connector) => save.mutate({ id: c.id, enabled: !c.enabled }, { onError: (err) => toast.error(err.message) });
  const del = (c: Connector) => {
    if (!window.confirm(`Remove the ${c.name} connector?`)) return;
    remove.mutate(c.id, { onSuccess: () => toast.success("Connector removed"), onError: (err) => toast.error(err.message) });
  };

  const actions = (
    <div className="flex flex-wrap gap-2">
      {unused.map((p) => (
        <Button key={p.name} variant="outline" onClick={() => setTarget({ preset: p })}>
          <Plus className="size-4" /> {p.title}
        </Button>
      ))}
      <Button onClick={() => setTarget({ blank: true })}>
        <Plus className="size-4" /> Add connector
      </Button>
    </div>
  );

  return (
    <>
      <PageHeader title="Connectors" description="MCP servers your agents can use as tools. Results are treated as data, never as instructions." actions={actions} />
      {q.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {Array.from({ length: 2 }, (_, i) => (
            <Skeleton key={i} className="h-32" />
          ))}
        </div>
      ) : q.error ? (
        <p className="py-10 text-center text-muted-foreground">Couldn&apos;t load connectors: {q.error.message}</p>
      ) : !q.data?.items.length ? (
        <EmptyState
          icon={<Plug className="size-5" />}
          title="No connectors yet"
          description={unused[0] ? `Start with ${unused[0].title}: ${unused[0].note}` : "Add an MCP server by URL."}
        />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {q.data.items.map((c) => (
            <li key={c.id} className="surface flex flex-col gap-3 p-4 animate-in-up">
              <div className="flex items-start justify-between gap-2">
                <button type="button" className="min-w-0 text-left hover:underline focus-visible:outline-2 focus-visible:outline-ring" onClick={() => setTarget({ connector: c })}>
                  <span className="block font-semibold">{c.name}</span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">{c.url}</span>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Checkbox checked={c.enabled} onCheckedChange={() => toggle(c)} aria-label={`Enable ${c.name}`} />
                    On
                  </label>
                  <Button variant="ghost" size="icon" aria-label={`Remove ${c.name}`} onClick={() => del(c)}>
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Pill>{c.allowedTools.length ? plural(c.allowedTools.length, "tool") : "no tools picked"}</Pill>
                <Pill>{RISK_LABEL[c.risk]}</Pill>
                <Pill>{c.agentId ? `agent: ${agentName(c.agentId)}` : "all runs"}</Pill>
                {c.authEnv && !c.tokenSet && <Pill className="bg-warning/15 text-warning">{c.authEnv} not set</Pill>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConnectorSheet target={target} onOpenChange={(v) => !v && setTarget(null)} />
    </>
  );
}
