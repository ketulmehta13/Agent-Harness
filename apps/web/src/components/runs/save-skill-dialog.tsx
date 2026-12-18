"use client";
// "Save as skill" (feature 21): a draft built from what this run did (goal, steps, checks), editable before saving.
// Saved skills are listed in every run's system prompt, and named in the first message of runs with a similar task.
import { SKILL_DESCRIPTION_MAX_CHARS, SKILL_MAX_CHARS, SKILL_NAME } from "@harness/shared/memory";
import { BookmarkPlus, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useMemoryActions, useSkillDraft, type SkillInput } from "@/hooks/memory";

export function SaveSkillDialog({ runId, open, onOpenChange }: { runId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const draft = useSkillDraft(runId, open);
  const { addSkill, editSkill } = useMemoryActions();
  const [form, setForm] = useState<SkillInput>({ name: "", description: "", body: "" });
  useEffect(() => {
    if (draft.data) setForm({ name: draft.data.name, description: draft.data.description, body: draft.data.body });
  }, [draft.data]);

  const badName = !SKILL_NAME.test(form.name);
  // Same name as an existing skill of yours: saving replaces it (the draft says so up front).
  const replacing = Boolean(draft.data?.nameTaken && form.name === draft.data.name);
  const save = replacing ? editSkill : addSkill;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (badName || !form.description.trim() || !form.body.trim()) return;
    save.mutate(form, {
      onSuccess: () => {
        toast.success(`Saved skill ${form.name}. Runs with a similar task will be pointed to it.`);
        onOpenChange(false);
      },
      onError: (err) => toast.error(err.message),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>Save as skill</DialogTitle>
            <DialogDescription>
              A playbook built from what this run did. Check it before saving: it guides future runs, so remove anything specific to this one.
            </DialogDescription>
          </DialogHeader>
          {draft.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-9" />
              <Skeleton className="h-9" />
              <Skeleton className="h-48" />
            </div>
          ) : draft.error ? (
            <p className="text-danger">{draft.error.message}</p>
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="sk-name">Name</Label>
                  <Input id="sk-name" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value.toLowerCase() }))} aria-invalid={badName} className="font-mono" />
                  <p className={badName ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
                    {badName ? "Lowercase letters, digits, - and _ (max 60)." : replacing ? "You have a skill with this name: saving replaces it." : "The agent loads it by this name."}
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sk-desc">When to use it</Label>
                  <Input id="sk-desc" value={form.description} maxLength={SKILL_DESCRIPTION_MAX_CHARS} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
                  <p className="text-xs text-muted-foreground">Matching tasks are found by these words and the name.</p>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sk-body">Playbook</Label>
                <Textarea id="sk-body" rows={14} value={form.body} maxLength={SKILL_MAX_CHARS} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))} className="font-mono text-xs" />
              </div>
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!draft.data || save.isPending || badName || !form.description.trim() || !form.body.trim()}>
              {save.isPending ? <Loader2 className="size-4 animate-spin" /> : <BookmarkPlus className="size-4" />}
              {replacing ? "Replace skill" : "Save skill"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
