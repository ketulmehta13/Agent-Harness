"use client";
// A workspace template: a task prompt with {{slots}}. Each slot becomes a field on the run form.
import { templateSlots } from "@harness/shared/template";
import { Loader2, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Pill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useTemplateActions } from "@/hooks/marketplace";

export function NewTemplateDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { create } = useTemplateActions();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const slots = templateSlots(prompt);
  const reset = () => {
    setTitle("");
    setDescription("");
    setPrompt("");
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !prompt.trim()) return;
    create.mutate(
      { title, description, prompt },
      {
        onSuccess: () => {
          toast.success("Template created");
          reset();
          onOpenChange(false);
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>New template</DialogTitle>
            <DialogDescription>A task you run often. Put {"{{name}}"} where a value changes each time; each one becomes a field.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="nt-title">Title</Label>
            <Input id="nt-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Summarize a repo" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="nt-desc">Description (optional)</Label>
            <Input id="nt-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="nt-prompt">Task</Label>
            <Textarea id="nt-prompt" rows={5} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Clone {{repo_url}} and summarize what it does." />
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {slots.length ? (
                <>
                  Fields:
                  {slots.map((s) => (
                    <Pill key={s} className="font-mono">
                      {s}
                    </Pill>
                  ))}
                </>
              ) : (
                "No fields: the task runs as written."
              )}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending || !title.trim() || !prompt.trim()}>
              {create.isPending ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
