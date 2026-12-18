"use client";
// Profile facts: short notes that go into every run's first message. Capped in total size.
import { FACT_MAX_CHARS } from "@harness/shared/memory";
import { Plus, UserRound } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useFacts, useMemoryActions } from "@/hooks/memory";
import { MemoryRow } from "./memory-row";

export function FactsPanel({ q }: { q: string }) {
  const facts = useFacts(q);
  const a = useMemoryActions();
  const [text, setText] = useState("");
  const fail = (err: Error) => toast.error(err.message);

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    a.addFact.mutate(text.trim(), { onSuccess: () => (setText(""), toast.success("Fact saved")), onError: fail });
  };
  const used = facts.data?.usedChars ?? 0;
  const cap = facts.data?.capChars ?? 1;

  return (
    <div className="space-y-3">
      <form onSubmit={add} className="flex gap-2">
        <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={FACT_MAX_CHARS} placeholder="Add a fact, e.g. I prefer TypeScript and pnpm" aria-label="New fact" />
        <Button type="submit" disabled={!text.trim() || a.addFact.isPending}>
          <Plus className="size-4" />
          Add
        </Button>
      </form>
      <div className="space-y-1">
        <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-valuenow={used} aria-valuemin={0} aria-valuemax={cap} aria-label="Space used by facts">
          <div className={used / cap > 0.9 ? "h-full bg-warning" : "h-full bg-primary"} style={{ width: `${Math.min(100, (used / cap) * 100)}%` }} />
        </div>
        <p className="text-xs text-muted-foreground">
          {used.toLocaleString()} / {cap.toLocaleString()} characters. Every fact goes into each new run; the agent can also add and change them.
        </p>
      </div>
      {facts.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : facts.error ? (
        <p className="py-6 text-center text-muted-foreground">Couldn&apos;t load facts: {facts.error.message}</p>
      ) : !facts.data?.items.length ? (
        <EmptyState icon={<UserRound className="size-5" />} title={q ? "No facts match" : "No facts yet"} description={q ? "Try other words." : "Facts are things the agent should always know about you."} />
      ) : (
        <ul className="surface divide-y divide-border animate-in-up">
          {facts.data.items.map((f) => (
            <MemoryRow
              key={f.id}
              text={f.text}
              maxLength={FACT_MAX_CHARS}
              busy={a.editFact.isPending || a.deleteFact.isPending}
              meta={
                <>
                  {f.runId ? (
                    <>
                      Saved by{" "}
                      <Link href={`/runs/${f.runId}`} className="underline-offset-4 hover:underline">
                        a run
                      </Link>
                    </>
                  ) : (
                    "Added by you"
                  )}{" "}
                  · {new Date(f.updatedAt).toLocaleDateString()}
                </>
              }
              onSave={(t) => a.editFact.mutateAsync({ id: f.id, text: t }).then(() => toast.success("Fact updated"), (err: Error) => (fail(err), Promise.reject(err)))}
              onDelete={() => {
                if (!window.confirm(`Delete this fact? New runs won't see it.\n\n${f.text.slice(0, 200)}`)) return;
                a.deleteFact.mutate(f.id, { onSuccess: () => toast.success("Fact deleted"), onError: fail });
              }}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
