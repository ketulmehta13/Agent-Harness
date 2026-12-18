"use client";
import { Check, Loader2, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useSaveAgent } from "@/hooks/queries";
import type { Agent, AgentInput } from "@/lib/api";
import { cn } from "@/lib/utils";

// Agent-selectable tools (the worker's defaultTools). Memory, skills, helpers and send_to_user are always on.
export const AGENT_TOOLS = [
  { name: "bash", note: "reviewed" },
  { name: "read_file", note: "" },
  { name: "write_file", note: "" },
  { name: "git_commit", note: "reviewed" },
  { name: "git_push", note: "needs approval" },
] as const;

const EMPTY: AgentInput = { name: "", systemPrompt: "", model: null, tools: [], maxSteps: 30, allowOut: [], gitName: null, gitEmail: null };
const toForm = (a: Agent | null): AgentInput =>
  a
    ? { name: a.name, systemPrompt: a.systemPrompt, model: a.model, tools: a.tools, maxSteps: a.maxSteps, allowOut: a.allowOut, gitName: a.gitName ?? null, gitEmail: a.gitEmail ?? null }
    : EMPTY;
const splitHosts = (s: string) => s.split(/[\s,]+/).map((h) => h.trim()).filter(Boolean);

/** Create (agent = null) or edit drawer, sliding in from the right. */
export function AgentSheet({ open, agent, onOpenChange, onPublish }: { open: boolean; agent: Agent | null; onOpenChange: (v: boolean) => void; onPublish?: (a: Agent) => void }) {
  const save = useSaveAgent();
  const [form, setForm] = useState<AgentInput>(EMPTY);
  const [hosts, setHosts] = useState("");

  // Reset the form each time the drawer opens, for whichever agent it opens on.
  useEffect(() => {
    if (!open) return;
    const f = toForm(agent);
    setForm(f);
    setHosts(f.allowOut.join("\n"));
  }, [open, agent]);

  const set = <K extends keyof AgentInput>(k: K, v: AgentInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const toggleTool = (name: string) => set("tools", form.tools.includes(name) ? form.tools.filter((t) => t !== name) : [...form.tools, name]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const body = {
      ...form,
      model: form.model?.trim() || null,
      gitName: form.gitName?.trim() || null,
      gitEmail: form.gitEmail?.trim() || null,
      allowOut: splitHosts(hosts),
      ...(agent ? { id: agent.id } : {}),
    };
    save.mutate(body, {
      onSuccess: () => {
        toast.success(agent ? "Agent saved" : "Agent created");
        onOpenChange(false);
      },
      onError: (err) => toast.error(err.message),
    });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <form onSubmit={submit} className="flex min-h-full flex-col">
          <SheetHeader>
            <SheetTitle>{agent ? "Edit agent" : "New agent"}</SheetTitle>
            <SheetDescription>An agent is a reusable setup: prompt, model, tools and limits.</SheetDescription>
          </SheetHeader>
          <div className="flex-1 space-y-5 px-6">
            <div className="space-y-2">
              <Label htmlFor="agent-name">Name</Label>
              <Input id="agent-name" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={100} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="agent-prompt">System prompt</Label>
              <Textarea id="agent-prompt" rows={6} value={form.systemPrompt} onChange={(e) => set("systemPrompt", e.target.value)} placeholder="You are a careful engineer. Run the tests before you finish." />
            </div>
            <div className="space-y-2">
              <Label htmlFor="agent-model">Model</Label>
              <Input id="agent-model" className="font-mono" value={form.model ?? ""} onChange={(e) => set("model", e.target.value)} placeholder="Server default" />
            </div>
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium">Tools</legend>
              <div className="flex flex-wrap gap-2">
                {AGENT_TOOLS.map((t) => {
                  const on = form.tools.includes(t.name);
                  return (
                    <label
                      key={t.name}
                      className={cn(
                        "flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 font-mono text-xs transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
                        on ? "border-primary/60 bg-accent font-medium text-primary" : "bg-card text-muted-foreground hover:bg-muted",
                      )}
                    >
                      <input type="checkbox" className="sr-only" checked={on} onChange={() => toggleTool(t.name)} />
                      {on && <Check className="size-3.5" aria-hidden />}
                      {t.name}
                      {t.note && <span className="font-sans text-[11px] opacity-70">· {t.note}</span>}
                    </label>
                  );
                })}
              </div>
              <p className="text-xs text-muted-foreground">None selected means all of them.</p>
            </fieldset>
            <div className="space-y-2">
              <Label htmlFor="agent-steps">Max steps</Label>
              <Input id="agent-steps" type="number" min={1} max={100} className="w-28" value={form.maxSteps} onChange={(e) => set("maxSteps", Number(e.target.value))} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="agent-hosts">Network allowlist</Label>
              <Textarea id="agent-hosts" rows={3} className="font-mono" value={hosts} onChange={(e) => setHosts(e.target.value)} placeholder={"pypi.org\n*.github.com"} />
              <p className="text-xs text-muted-foreground">One host, wildcard or CIDR per line. Everything else is blocked.</p>
            </div>
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium">Git author</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="agent-git-name" className="text-xs text-muted-foreground">Name</Label>
                  <Input id="agent-git-name" value={form.gitName ?? ""} onChange={(e) => set("gitName", e.target.value || null)} placeholder={form.name || "Agent name"} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="agent-git-email" className="text-xs text-muted-foreground">Email</Label>
                  <Input id="agent-git-email" type="email" value={form.gitEmail ?? ""} onChange={(e) => set("gitEmail", e.target.value || null)} placeholder="Your account email" />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">Who the agent&apos;s commits are by. Commits never carry AI attribution; it&apos;s stripped automatically.</p>
            </fieldset>
          </div>
          <SheetFooter>
            {agent && onPublish && (
              <Button type="button" variant="outline" onClick={() => onPublish(agent)}>
                <Upload className="size-4" />
                Publish to marketplace
              </Button>
            )}
            <Button type="submit" disabled={!form.name.trim() || save.isPending}>
              {save.isPending && <Loader2 className="size-4 animate-spin" />}
              {agent ? "Save changes" : "Create agent"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
