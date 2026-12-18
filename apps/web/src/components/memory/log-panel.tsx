"use client";
// The dated log: what happened in earlier runs. A new run recalls the entries most related to its task.
import { EVENT_MAX_CHARS } from "@harness/shared/memory";
import { History, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useMemoryActions, useMemoryLog } from "@/hooks/memory";
import { MemoryRow } from "./memory-row";

export function LogPanel({ q }: { q: string }) {
  const log = useMemoryLog(q);
  const a = useMemoryActions();
  const [text, setText] = useState("");
  const fail = (err: Error) => toast.error(err.message);
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    a.addEvent.mutate(text.trim(), { onSuccess: () => (setText(""), toast.success("Entry added")), onError: fail });
  };

  return (
    <div className="space-y-3">
      <form onSubmit={add} className="flex gap-2">
        <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={EVENT_MAX_CHARS} placeholder="Add an entry, e.g. Moved the blog to Astro" aria-label="New log entry" />
        <Button type="submit" disabled={!text.trim() || a.addEvent.isPending}>
          <Plus className="size-4" />
          Add
        </Button>
      </form>
      <p className="text-xs text-muted-foreground">Newest first. A new run is shown the few entries most related to its task.</p>
      {log.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : log.error ? (
        <p className="py-6 text-center text-muted-foreground">Couldn&apos;t load the log: {log.error.message}</p>
      ) : !items.length ? (
        <EmptyState icon={<History className="size-5" />} title={q ? "No entries match" : "The log is empty"} description={q ? "Try other words." : "Runs add an entry when something worth remembering happens."} />
      ) : (
        <>
          <ul className="surface divide-y divide-border animate-in-up">
            {items.map((e) => (
              <MemoryRow
                key={e.id}
                text={e.text}
                maxLength={EVENT_MAX_CHARS}
                busy={a.editEvent.isPending || a.deleteEvent.isPending}
                meta={
                  <>
                    {new Date(e.occurredAt).toLocaleString()}
                    {e.runId && (
                      <>
                        {" · "}
                        <Link href={`/runs/${e.runId}`} className="underline-offset-4 hover:underline">
                          from a run
                        </Link>
                      </>
                    )}
                  </>
                }
                onSave={(t) => a.editEvent.mutateAsync({ id: e.id, text: t }).then(() => toast.success("Entry updated"), (err: Error) => (fail(err), Promise.reject(err)))}
                onDelete={() => {
                  if (!window.confirm(`Delete this log entry?\n\n${e.text.slice(0, 200)}`)) return;
                  a.deleteEvent.mutate(e.id, { onSuccess: () => toast.success("Entry deleted"), onError: fail });
                }}
              />
            ))}
          </ul>
          {log.hasNextPage && (
            <div className="flex justify-center">
              <Button variant="outline" size="sm" onClick={() => void log.fetchNextPage()} disabled={log.isFetchingNextPage}>
                {log.isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
