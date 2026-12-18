"use client";
// Fork from a step: a new run keeps the steps before it and continues from there, optionally with an
// edited task. The sandbox comes back from the latest checkpoint before that step, if there is one.
import { GitBranch, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useRunActions } from "@/hooks/queries";

type Props = {
  runId: string;
  task: string;
  /** Agent steps in order: step number and its Step row index. */
  steps: { step: number; index: number }[];
  /** Step row indexes with a sandbox checkpoint. */
  checkpoints: number[];
  /** The step to preselect; null = closed. */
  at: number | null;
  onClose: () => void;
};

export function ForkDialog({ runId, task, steps, checkpoints, at, onClose }: Props) {
  const router = useRouter();
  const { fork } = useRunActions(runId);
  const [step, setStep] = useState(1);
  const [text, setText] = useState(task);

  useEffect(() => {
    if (at === null) return;
    setStep(at);
    setText(task);
  }, [at, task]);

  const row = steps.find((s) => s.step === step)?.index;
  // Same rule as the worker: the latest checkpoint at or before the fork point restores the files.
  const restored = row !== undefined && checkpoints.some((c) => c <= row);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const edited = text.trim();
    fork.mutate(
      { fromStep: step, ...(edited && edited !== task ? { task: edited } : {}) },
      {
        onSuccess: (r) => {
          toast.success(`Forked from step ${step}`);
          onClose();
          router.push(`/runs/${r.runId}`);
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  return (
    <Dialog open={at !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Fork this run</DialogTitle>
            <DialogDescription>A new run keeps the steps before the one you pick and redoes it from there.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="fork-step">Redo from step</Label>
            <Select value={String(step)} onValueChange={(v) => setStep(Number(v))}>
              <SelectTrigger id="fork-step" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {steps.map((s) => (
                  <SelectItem key={s.step} value={String(s.step)}>
                    Step {s.step}
                    {s.step === 1 ? " (start over)" : ` (keeps steps 1–${s.step - 1})`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {restored ? "Files come back from a checkpoint saved before this step." : "No checkpoint before this step: the fork starts with a fresh sandbox."}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fork-task">Task</Label>
            <Textarea id="fork-task" value={text} onChange={(e) => setText(e.target.value)} rows={5} className="max-h-60" />
            <p className="text-xs text-muted-foreground">Edit it to steer the new run differently.</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={fork.isPending || !text.trim()}>
              {fork.isPending ? <Loader2 className="size-4 animate-spin" /> : <GitBranch className="size-4" />}
              Fork
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
