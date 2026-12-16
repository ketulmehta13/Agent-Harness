"use client";
import { FileText } from "lucide-react";
import { useMemo, useState } from "react";
import { unwrapUntrusted } from "@/lib/format";
import type { TimelineItem } from "@/lib/timeline";
import { cn } from "@/lib/utils";

type FileView = { path: string; content: string; how: "written" | "read" };

/** Files the agent wrote or read, from the run's own steps (the API never touches the sandbox). */
export function filesFrom(items: TimelineItem[]): FileView[] {
  const files = new Map<string, FileView>();
  for (const it of items) {
    if (it.kind !== "tool" || !it.input || typeof it.input !== "object") continue;
    const input = it.input as { path?: unknown; content?: unknown };
    if (typeof input.path !== "string") continue;
    if (it.name === "write_file" && typeof input.content === "string") files.set(input.path, { path: input.path, content: input.content, how: "written" });
    else if (it.name === "read_file" && it.output !== undefined && !it.isError) files.set(input.path, { path: input.path, content: unwrapUntrusted(it.output), how: "read" });
  }
  return [...files.values()];
}

export function FilesPanel({ items }: { items: TimelineItem[] }) {
  const files = useMemo(() => filesFrom(items), [items]);
  const [selected, setSelected] = useState<string | null>(null);
  const current = files.find((f) => f.path === selected) ?? files[0];
  if (!current) return <p className="py-10 text-center text-muted-foreground">No files written or read yet.</p>;
  return (
    <div className="grid gap-3 md:grid-cols-[200px_minmax(0,1fr)]">
      <ul className="space-y-0.5">
        {files.map((f) => (
          <li key={f.path}>
            <button
              type="button"
              onClick={() => setSelected(f.path)}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-xs text-muted-foreground hover:bg-muted",
                f.path === current.path && "bg-accent text-primary hover:bg-accent",
              )}
            >
              <FileText className="size-3.5 shrink-0" />
              <span className="truncate">{f.path}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="min-w-0">
        <p className="mb-2 text-xs text-muted-foreground">
          <span className="font-mono text-foreground">{current.path}</span> · {current.how === "written" ? "written by the agent" : "as the agent read it"}
        </p>
        <pre className="max-h-[calc(100dvh-380px)] min-h-40 overflow-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed">{current.content}</pre>
      </div>
    </div>
  );
}
