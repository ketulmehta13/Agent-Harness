"use client";
import { Bot, Plus } from "lucide-react";
import { useState } from "react";
import { AgentSheet } from "@/components/agents/agent-sheet";
import { PublishDialog, type PublishTarget } from "@/components/marketplace/publish-dialog";
import { EmptyState, PageHeader } from "@/components/page-header";
import { Pill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAgents } from "@/hooks/queries";
import { useActiveWorkspace } from "@/hooks/workspaces";
import type { Agent } from "@/lib/api";
import { timeAgo, plural } from "@/lib/format";

export default function AgentsPage() {
  const agents = useAgents();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Agent | null>(null);
  const [publishing, setPublishing] = useState<PublishTarget | null>(null);
  const { can } = useActiveWorkspace();
  // Publishing makes the config public, so it is for workspace owners (the API checks too).
  const onPublish = (a: Agent) => {
    setOpen(false);
    setPublishing({ kind: "agent", id: a.id, name: a.name, description: a.systemPrompt.slice(0, 300) });
  };
  const openFor = (a: Agent | null) => {
    setEditing(a);
    setOpen(true);
  };
  const newButton = (
    <Button onClick={() => openFor(null)}>
      <Plus className="size-4" />
      New agent
    </Button>
  );

  return (
    <>
      <PageHeader title="Agents" description="Reusable setups: prompt, model, tools and limits." actions={newButton} />
      {agents.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      ) : agents.error ? (
        <p className="py-10 text-center text-muted-foreground">Couldn&apos;t load agents: {agents.error.message}</p>
      ) : !agents.data?.length ? (
        <EmptyState icon={<Bot className="size-5" />} title="No agents yet" description="Runs use the default setup until you create one." action={newButton} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {agents.data.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => openFor(a)}
                className="surface flex h-full w-full flex-col gap-3 p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring animate-in-up"
              >
                <div className="flex w-full items-start justify-between gap-2">
                  <span className="truncate font-semibold">{a.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(a.updatedAt)}</span>
                </div>
                <p className="line-clamp-2 text-muted-foreground">{a.systemPrompt || "No system prompt"}</p>
                <div className="mt-auto flex flex-wrap gap-1.5">
                  <Pill className="font-mono">{a.model ?? "default model"}</Pill>
                  <Pill>{plural(a.maxSteps, "step")}</Pill>
                  <Pill>{a.tools.length ? plural(a.tools.length, "tool") : "all tools"}</Pill>
                  {a.allowOut.length > 0 && <Pill>{plural(a.allowOut.length, "host")}</Pill>}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
      <AgentSheet open={open} agent={editing} onOpenChange={setOpen} {...(can("owner") ? { onPublish } : {})} />
      <PublishDialog target={publishing} onOpenChange={(v) => !v && setPublishing(null)} />
    </>
  );
}
