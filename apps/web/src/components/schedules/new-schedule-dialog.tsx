"use client";
import { Loader2, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useAgents, useScheduleActions } from "@/hooks/queries";
import { describeCron, describeInterval } from "@/lib/cron";
import { cn } from "@/lib/utils";

const NO_AGENT = "__none";
type Mode = "cron" | "interval";

export function NewScheduleDialog() {
  const agents = useAgents();
  const { create } = useScheduleActions();
  const [open, setOpen] = useState(false);
  const [task, setTask] = useState("");
  const [agentId, setAgentId] = useState(NO_AGENT);
  const [mode, setMode] = useState<Mode>("cron");
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [minutes, setMinutes] = useState(60);

  const preview = mode === "cron" ? describeCron(cron) : minutes >= 1 ? ({ ok: true, text: describeInterval(minutes * 60) } as const) : ({ ok: false, error: "At least 1 minute" } as const);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    create.mutate(
      { task, ...(agentId !== NO_AGENT ? { agentId } : {}), ...(mode === "cron" ? { cron: cron.trim() } : { intervalSeconds: minutes * 60 }) },
      {
        onSuccess: () => {
          toast.success("Schedule created");
          setOpen(false);
          setTask("");
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus className="size-4" />
          New schedule
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New schedule</DialogTitle>
            <DialogDescription>Each firing starts a full run, unattended. Use send_to_user in the task to hear back.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="sched-task">Task</Label>
            <Textarea id="sched-task" rows={4} value={task} onChange={(e) => setTask(e.target.value)} placeholder="Check https://example.com/status and send me a one-line summary." required />
          </div>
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
            <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)}>
              <TabsList>
                <TabsTrigger value="cron">Cron</TabsTrigger>
                <TabsTrigger value="interval">Interval</TabsTrigger>
              </TabsList>
            </Tabs>
            {mode === "cron" ? (
              <Input aria-label="Cron expression" className="font-mono" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 9 * * 1-5" />
            ) : (
              <div className="flex items-center gap-2">
                <Input aria-label="Interval in minutes" type="number" min={1} className="w-28" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
                <span className="text-muted-foreground">minutes</span>
              </div>
            )}
            {/* Live, readable preview; Temporal validates for real on save. Times are UTC (Temporal's default). */}
            <p aria-live="polite" className={cn("text-sm", preview.ok ? "text-muted-foreground" : "text-destructive")}>
              {preview.ok ? `${preview.text}${mode === "cron" ? " (UTC)" : ""}` : preview.error}
            </p>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={!task.trim() || !preview.ok || create.isPending}>
              {create.isPending && <Loader2 className="size-4 animate-spin" />}
              Create schedule
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
