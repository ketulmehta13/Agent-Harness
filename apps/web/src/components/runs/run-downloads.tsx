"use client";
// The run's stored files: what the agent saved in ./outputs/ and what the user attached. Downloads go
// through the API with the bearer token; nothing is rendered inline.
import { formatBytes } from "@harness/shared/files";
import { Download, FileDown, Loader2, Paperclip } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useRunFiles } from "@/hooks/queries";
import { downloadRunFile, type RunFile } from "@/lib/api";

export function RunDownloads({ runId, active }: { runId: string; active: boolean }) {
  const q = useRunFiles(runId, active);
  const { refetch } = q;
  // One last look when the run stops: outputs are saved just before it finishes.
  useEffect(() => {
    if (!active) void refetch();
  }, [active, refetch]);
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  const outputs = items.filter((f) => f.kind === "output");
  const inputs = items.filter((f) => f.kind === "input");
  return (
    <div className="mb-4 space-y-3 border-b pb-4">
      {outputs.length > 0 && <Group title="From the agent" icon={<FileDown className="size-3.5" />} runId={runId} files={outputs} />}
      {inputs.length > 0 && <Group title="You attached" icon={<Paperclip className="size-3.5" />} runId={runId} files={inputs} />}
    </div>
  );
}

function Group({ title, icon, runId, files }: { title: string; icon: React.ReactNode; runId: string; files: RunFile[] }) {
  return (
    <div>
      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        {icon}
        {title}
      </h3>
      <ul className="space-y-1">
        {files.map((f) => (
          <FileRow key={f.id} runId={runId} file={f} />
        ))}
      </ul>
    </div>
  );
}

function FileRow({ runId, file }: { runId: string; file: RunFile }) {
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      await downloadRunFile(runId, file);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "download failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex items-center justify-between gap-2 rounded-md px-2 py-1 hover:bg-muted">
      <span className="min-w-0 truncate font-mono text-xs" title={file.name}>
        {file.name}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <span className="text-xs text-muted-foreground">{formatBytes(file.size)}</span>
        <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={`Download ${file.name}`} disabled={busy} onClick={download}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
        </Button>
      </span>
    </li>
  );
}
