"use client";
import { Loader2, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useAgents, useStartRun } from "@/hooks/queries";

const NO_AGENT = "__none";

export function NewRunDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const router = useRouter();
  const agents = useAgents();
  const start = useStartRun();
  const [task, setTask] = useState("");
  const [agentId, setAgentId] = useState(NO_AGENT);
  const [threadId, setThreadId] = useState("");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start.mutate(
      { task, ...(agentId !== NO_AGENT ? { agentId } : {}), ...(threadId.trim() ? { threadId: threadId.trim() } : {}) },
      {
        onSuccess: ({ runId }) => {
          onOpenChange(false);
          setTask("");
          router.push(`/runs/${runId}`);
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button>
          <Plus className="size-4" />
          New run
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Start a run</DialogTitle>
            <DialogDescription>The agent works in its own sandbox. You can watch it live and approve risky actions.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="task">Task</Label>
            <Textarea id="task" value={task} onChange={(e) => setTask(e.target.value)} rows={5} placeholder="e.g. Write a Python script that prints the first 20 primes, run it, and send me the output." required />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Agent</Label>
              <Select value={agentId} onValueChange={setAgentId}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_AGENT}>Default (all tools)</SelectItem>
                  {agents.data?.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="thread">Thread (optional)</Label>
              <Input id="thread" value={threadId} onChange={(e) => setThreadId(e.target.value)} placeholder="e.g. support-chat" className="font-mono" />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">With a thread, the run stays open after answering and waits for your next message.</p>
          <DialogFooter>
            <Button type="submit" disabled={!task.trim() || start.isPending}>
              {start.isPending && <Loader2 className="size-4 animate-spin" />}
              Start run
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
