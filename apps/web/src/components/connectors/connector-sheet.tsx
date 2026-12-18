"use client";
// Add or edit an MCP connector: server URL, token env var, which agent gets it, risk, and the allowed
// tools, picked from what the server offers ("Discover tools").
import { Check, Loader2, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useAgents, useConnectorActions } from "@/hooks/queries";
import type { Connector, ConnectorInput, ConnectorPreset, ConnectorRisk, DiscoveredTool } from "@/lib/api";
import { cn } from "@/lib/utils";

const ALL_RUNS = "__all";
const EMPTY: ConnectorInput = { name: "", url: "", authEnv: null, allowedTools: [], risk: "review", agentId: null, enabled: true };
const RISKS: { value: ConnectorRisk; label: string }[] = [
  { value: "review", label: "Reviewed: the safety model checks each call" },
  { value: "irreversible", label: "Approval: you approve each call" },
  { value: "safe", label: "Safe: read-only tools, no checks" },
];

export type SheetTarget = { connector: Connector } | { preset: ConnectorPreset } | { blank: true };

export function ConnectorSheet({ target, onOpenChange }: { target: SheetTarget | null; onOpenChange: (open: boolean) => void }) {
  const agents = useAgents();
  const { save, discover } = useConnectorActions();
  const [form, setForm] = useState<ConnectorInput>(EMPTY);
  const [found, setFound] = useState<DiscoveredTool[] | null>(null);
  const editing = target && "connector" in target ? target.connector : null;

  useEffect(() => {
    if (!target) return;
    setFound(null);
    if ("connector" in target) {
      const c = target.connector;
      setForm({ name: c.name, url: c.url, authEnv: c.authEnv, allowedTools: c.allowedTools, risk: c.risk, agentId: c.agentId, enabled: c.enabled });
    } else if ("preset" in target) {
      const p = target.preset;
      setForm({ ...EMPTY, name: p.name, url: p.url, authEnv: p.authEnv, allowedTools: p.allowedTools, risk: p.risk });
    } else setForm(EMPTY);
  }, [target]);

  const set = <K extends keyof ConnectorInput>(k: K, v: ConnectorInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const toggle = (name: string) => set("allowedTools", form.allowedTools.includes(name) ? form.allowedTools.filter((t) => t !== name) : [...form.allowedTools, name]);
  // Tools to show: what the server offered, plus any already allowed (so they can be unticked before discovery).
  const shown = [...(found ?? []), ...form.allowedTools.filter((n) => !found?.some((t) => t.name === n)).map((name) => ({ name, description: "" }))];

  const runDiscover = () =>
    discover.mutate(
      { url: form.url.trim(), authEnv: form.authEnv?.trim() || null },
      { onSuccess: (r) => setFound(r.tools), onError: (err) => toast.error(err.message) },
    );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const body = { ...form, name: form.name.trim(), url: form.url.trim(), authEnv: form.authEnv?.trim() || null, ...(editing ? { id: editing.id } : {}) };
    save.mutate(body, {
      onSuccess: () => {
        toast.success(editing ? "Connector saved" : "Connector added");
        onOpenChange(false);
      },
      onError: (err) => toast.error(err.message),
    });
  };

  return (
    <Sheet open={target !== null} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <form onSubmit={submit} className="flex min-h-full flex-col">
          <SheetHeader>
            <SheetTitle>{editing ? `Edit ${editing.name}` : "Add connector"}</SheetTitle>
            <SheetDescription>An MCP server whose tools your agents can call. What it returns is treated as data, never as instructions.</SheetDescription>
          </SheetHeader>
          <div className="flex-1 space-y-5 px-6">
            <div className="space-y-2">
              <Label htmlFor="conn-name">Name</Label>
              <Input id="conn-name" className="font-mono" value={form.name} onChange={(e) => set("name", e.target.value.toLowerCase())} maxLength={24} placeholder="github" required />
              <p className="text-xs text-muted-foreground">
                Tools show up to the agent as <span className="font-mono">mcp__{form.name || "name"}__tool</span>.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="conn-url">Server URL</Label>
              <Input id="conn-url" type="url" inputMode="url" className="font-mono" value={form.url} onChange={(e) => set("url", e.target.value)} placeholder="https://example.com/mcp" required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="conn-env">Token env var (optional)</Label>
              <Input id="conn-env" className="font-mono" value={form.authEnv ?? ""} onChange={(e) => set("authEnv", e.target.value.toUpperCase() || null)} placeholder="MCP_GITHUB_TOKEN" />
              <p className="text-xs text-muted-foreground">
                Name of a variable in the server&apos;s .env starting with MCP_. Sent as a bearer token; the value never reaches the agent or this page.
                {editing?.tokenSet === false && <span className="text-warning"> It isn&apos;t set on the server yet.</span>}
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Used by</Label>
                <Select value={form.agentId ?? ALL_RUNS} onValueChange={(v) => set("agentId", v === ALL_RUNS ? null : v)}>
                  <SelectTrigger className="w-full" aria-label="Used by">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_RUNS}>All my runs</SelectItem>
                    {agents.data?.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        Agent: {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Checks</Label>
                <Select value={form.risk} onValueChange={(v) => set("risk", v as ConnectorRisk)}>
                  <SelectTrigger className="w-full" aria-label="Checks">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {RISKS.map((r) => (
                      <SelectItem key={r.value} value={r.value}>
                        {r.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <fieldset className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <legend className="text-sm font-medium">Allowed tools</legend>
                <Button type="button" size="sm" variant="outline" disabled={!form.url.trim() || discover.isPending} onClick={runDiscover}>
                  {discover.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Search className="size-3.5" />}
                  Discover tools
                </Button>
              </div>
              {shown.length ? (
                <ul className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-1">
                  {shown.map((t) => {
                    const on = form.allowedTools.includes(t.name);
                    return (
                      <li key={t.name}>
                        <label
                          className={cn(
                            "flex cursor-pointer items-start gap-2 rounded px-2 py-1.5 text-xs transition-colors has-focus-visible:outline-2 has-focus-visible:outline-ring",
                            on ? "bg-accent" : "hover:bg-muted",
                          )}
                        >
                          <input type="checkbox" className="sr-only" checked={on} onChange={() => toggle(t.name)} />
                          <span className={cn("mt-0.5 grid size-4 shrink-0 place-items-center rounded border", on && "border-primary bg-primary text-primary-foreground")}>
                            {on && <Check className="size-3" aria-hidden />}
                          </span>
                          <span className="min-w-0">
                            <span className="font-mono font-medium">{t.name}</span>
                            {t.description && <span className="block text-muted-foreground">{t.description}</span>}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">Press Discover tools to see what the server offers. Only ticked tools are given to agents.</p>
              )}
            </fieldset>
          </div>
          <SheetFooter>
            <Button type="submit" disabled={!form.name.trim() || !form.url.trim() || save.isPending}>
              {save.isPending && <Loader2 className="size-4 animate-spin" />}
              {editing ? "Save changes" : "Add connector"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
