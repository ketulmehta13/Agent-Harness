"use client";
// Skills: playbooks the agent loads with read_skill. Built-in ones are read-only (copy one to change
// it: your copy replaces it for you); your own can be edited and deleted.
import { SKILL_DESCRIPTION_MAX_CHARS, SKILL_MAX_CHARS, SKILL_NAME } from "@harness/shared/memory";
import { BookOpen, Loader2, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/page-header";
import { Pill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useMemoryActions, useSkill, useSkills, type SkillInput } from "@/hooks/memory";

/** What the dialog shows: a skill by name (view/edit), or a new one (maybe prefilled from a copy). */
type Open = { name: string } | { create: SkillInput } | null;

export function SkillsPanel({ q }: { q: string }) {
  const skills = useSkills(q);
  const [open, setOpen] = useState<Open>(null);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">The agent sees each skill&apos;s name and description, and loads the full text when a task fits.</p>
        <Button size="sm" onClick={() => setOpen({ create: { name: "", description: "", body: "" } })}>
          <Plus className="size-4" />
          New skill
        </Button>
      </div>
      {skills.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : skills.error ? (
        <p className="py-6 text-center text-muted-foreground">Couldn&apos;t load skills: {skills.error.message}</p>
      ) : !skills.data?.items.length ? (
        <EmptyState icon={<BookOpen className="size-5" />} title={q ? "No skills match" : "No skills yet"} description={q ? "Try other words." : "Write a playbook the agent can follow, step by step."} />
      ) : (
        <ul className="surface divide-y divide-border animate-in-up">
          {skills.data.items.map((s) => (
            <li key={s.name}>
              <button type="button" onClick={() => setOpen({ name: s.name })} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none">
                <BookOpen className="mt-0.5 size-4 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-mono text-sm">
                    {s.name}
                    <Pill>{s.source === "user" ? "yours" : "built-in"}</Pill>
                  </span>
                  <span className="mt-0.5 block truncate text-muted-foreground">{s.description}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <SkillDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}

function SkillDialog({ open, onOpenChange }: { open: Open; onOpenChange: (o: Open) => void }) {
  const viewing = open && "name" in open ? open.name : null;
  const skill = useSkill(viewing);
  const a = useMemoryActions();
  const [form, setForm] = useState<SkillInput>({ name: "", description: "", body: "" });

  const creating = Boolean(open && "create" in open);
  const own = skill.data?.source === "user";
  const editable = creating || own;
  useEffect(() => {
    if (open && "create" in open) setForm(open.create);
    else if (skill.data) setForm({ name: skill.data.name, description: skill.data.description, body: skill.data.body });
  }, [open, skill.data]);

  const nameOk = SKILL_NAME.test(form.name);
  const close = () => onOpenChange(null);
  const fail = (err: Error) => toast.error(err.message);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) a.addSkill.mutate(form, { onSuccess: () => (toast.success("Skill saved"), close()), onError: fail });
    else a.editSkill.mutate(form, { onSuccess: () => (toast.success("Skill updated"), close()), onError: fail });
  };
  const del = () => {
    if (!window.confirm(`Delete the skill "${form.name}"?`)) return;
    a.deleteSkill.mutate(form.name, { onSuccess: () => (toast.success("Skill deleted"), close()), onError: fail });
  };
  const busy = a.addSkill.isPending || a.editSkill.isPending;

  return (
    <Dialog open={open !== null} onOpenChange={(v) => !v && close()}>
      <DialogContent className="sm:max-w-2xl">
        {viewing && skill.isLoading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <form onSubmit={save} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{creating ? "New skill" : form.name}</DialogTitle>
              <DialogDescription>
                {creating
                  ? "A playbook in markdown. Give it a short name and a one-line description of when to use it."
                  : own
                    ? "Your skill. Changes apply to runs that start after you save."
                    : "A built-in skill (read-only). Make a copy to change it: your copy replaces it for your runs."}
              </DialogDescription>
            </DialogHeader>
            {creating && (
              <div className="space-y-1.5">
                <Label htmlFor="skill-name">Name</Label>
                <Input id="skill-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase() })} placeholder="release-notes" maxLength={60} className="font-mono" />
                {form.name && !nameOk && <p className="text-xs text-danger">Lowercase letters, digits, - and _ only, starting with a letter or digit.</p>}
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="skill-desc">Description</Label>
              <Input id="skill-desc" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={SKILL_DESCRIPTION_MAX_CHARS} readOnly={!editable} placeholder="When to use it, in one line" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="skill-body">Playbook</Label>
              <Textarea id="skill-body" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} maxLength={SKILL_MAX_CHARS} readOnly={!editable} rows={12} className="max-h-[50vh] font-mono text-xs" />
            </div>
            <DialogFooter className="gap-2 sm:justify-between">
              <div>
                {own && (
                  <Button type="button" variant="ghost" onClick={del} disabled={a.deleteSkill.isPending} className="text-danger">
                    <Trash2 className="size-4" />
                    Delete
                  </Button>
                )}
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="ghost" onClick={close}>
                  {editable ? "Cancel" : "Close"}
                </Button>
                {editable ? (
                  <Button type="submit" disabled={busy || !nameOk || !form.description.trim() || !form.body.trim()}>
                    {busy && <Loader2 className="size-4 animate-spin" />}
                    Save
                  </Button>
                ) : (
                  skill.data && (
                    <Button type="button" onClick={() => onOpenChange({ create: { name: skill.data.name, description: skill.data.description, body: skill.data.body } })}>
                      Make my copy
                    </Button>
                  )
                )}
              </div>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
