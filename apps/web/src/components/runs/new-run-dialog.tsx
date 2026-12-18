"use client";
import { INPUT_EXTENSIONS, INPUT_LIMITS, formatBytes, inputFileProblem } from "@harness/shared/files";
import { BookOpen, Loader2, Paperclip, Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useDeferredValue, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useSkillSuggestions } from "@/hooks/memory";
import { useAgents, useStartRun } from "@/hooks/queries";
import { uploadFile } from "@/lib/api";

const NO_AGENT = "__none";
const ACCEPT = INPUT_EXTENSIONS.map((e) => `.${e}`).join(",");

export function NewRunDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const router = useRouter();
  const agents = useAgents();
  const start = useStartRun();
  const [task, setTask] = useState("");
  // Saved skills that fit the task (the worker names the same ones to the agent). Deferred: not one request per key.
  const suggestions = useSkillSuggestions(useDeferredValue(task));
  const [agentId, setAgentId] = useState(NO_AGENT);
  const [threadId, setThreadId] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [desktop, setDesktop] = useState(false);
  const [uploading, setUploading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  // Checked here for a quick answer; the API checks the same rules again.
  const addFiles = (list: FileList | null) => {
    const next = [...files];
    for (const f of list ?? []) {
      const problem = inputFileProblem(f.name, f.size);
      if (problem) toast.error(`${f.name}: ${problem}`);
      else if (next.some((x) => x.name === f.name)) toast.error(`${f.name} is already attached`);
      else if (next.length >= INPUT_LIMITS.maxFiles) toast.error(`At most ${INPUT_LIMITS.maxFiles} files per run`);
      else next.push(f);
    }
    setFiles(next);
    if (picker.current) picker.current.value = "";
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    let ids: string[] = [];
    if (files.length) {
      setUploading(true);
      try {
        ids = (await Promise.all(files.map(uploadFile))).map((f) => f.id);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "upload failed");
        return;
      } finally {
        setUploading(false);
      }
    }
    start.mutate(
      { task, ...(agentId !== NO_AGENT ? { agentId } : {}), ...(threadId.trim() ? { threadId: threadId.trim() } : {}), ...(ids.length ? { files: ids } : {}), ...(desktop ? { desktop: true } : {}) },
      {
        onSuccess: ({ runId }) => {
          onOpenChange(false);
          setTask("");
          setFiles([]);
          router.push(`/runs/${runId}`);
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };
  const busy = uploading || start.isPending;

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
            {!!suggestions.data?.length && (
              <p className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="skill-suggestions">
                <BookOpen className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                <span>
                  Matching skill{suggestions.data.length > 1 ? "s" : ""}: <span className="font-mono text-foreground">{suggestions.data.map((s) => s.name).join(", ")}</span>. The agent is told to read{" "}
                  {suggestions.data.length > 1 ? "them" : "it"} first.
                </span>
              </p>
            )}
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
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="run-files">Files (optional)</Label>
              <input id="run-files" ref={picker} type="file" multiple accept={ACCEPT} className="sr-only" onChange={(e) => addFiles(e.target.files)} disabled={!!threadId.trim()} />
              <Button type="button" variant="outline" size="sm" onClick={() => picker.current?.click()} disabled={!!threadId.trim() || files.length >= INPUT_LIMITS.maxFiles}>
                <Paperclip className="size-3.5" />
                Attach files
              </Button>
            </div>
            {files.length > 0 && (
              <ul className="space-y-1" aria-label="Attached files">
                {files.map((f) => (
                  <li key={f.name} className="flex items-center justify-between gap-2 rounded-md bg-muted px-2 py-1 text-xs">
                    <span className="min-w-0 truncate font-mono">{f.name}</span>
                    <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
                      {formatBytes(f.size)}
                      <button type="button" className="rounded p-0.5 hover:bg-background focus-visible:outline-2 focus-visible:outline-ring" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((x) => x !== f))}>
                        <X className="size-3.5" />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">
              {threadId.trim()
                ? "Files can't be attached to a thread."
                : `Copied to ./inputs/ for the agent. Up to ${INPUT_LIMITS.maxFiles} files, ${INPUT_LIMITS.maxBytes / 1024 / 1024} MB each: data, text, code, images, PDF. Files the agent saves in ./outputs/ appear on the run page.`}
            </p>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={desktop} onCheckedChange={(v) => setDesktop(v === true)} className="mt-0.5" />
            <span>
              Desktop with live view
              <span className="block text-xs text-muted-foreground">A screen and a browser in the sandbox. Watch it on the run page and take over when you need to. Local Docker only.</span>
            </span>
          </label>
          <DialogFooter>
            <Button type="submit" disabled={!task.trim() || busy}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              {uploading ? "Uploading…" : "Start run"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
