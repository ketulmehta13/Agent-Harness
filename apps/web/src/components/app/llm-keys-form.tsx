"use client";
// Settings > Your LLM keys: save your own Groq or Anthropic key. Runs then use it for the provider the server
// is set up with, and that spend is shown apart from (and not counted against) the daily budget.
// Keys are write-only: after saving, only the last 4 characters ever come back.
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useLlmKeyActions, useLlmKeys } from "@/hooks/queries";
import type { LlmKeyProvider } from "@/lib/api";

const PROVIDERS: { id: LlmKeyProvider; name: string; placeholder: string }[] = [
  { id: "groq", name: "Groq", placeholder: "gsk_..." },
  { id: "claude", name: "Anthropic (Claude)", placeholder: "sk-ant-..." },
];

export function LlmKeysForm() {
  const q = useLlmKeys();
  if (q.isLoading) return <Skeleton className="h-28" />;
  if (!q.data) return <p className="text-muted-foreground">Couldn&apos;t load your keys.</p>;
  const { keys, available, activeProvider } = q.data;
  return (
    <div className="space-y-4">
      {!available && <p className="text-xs text-muted-foreground">Not set up on this server (SECRETS_MASTER_KEY). Saved keys can still be removed.</p>}
      {PROVIDERS.map((p) => (
        <KeyRow key={p.id} provider={p} saved={keys.find((k) => k.provider === p.id)} active={activeProvider === p.id} canSave={available} />
      ))}
    </div>
  );
}

function KeyRow({
  provider,
  saved,
  active,
  canSave,
}: {
  provider: (typeof PROVIDERS)[number];
  saved: { last4: string; updatedAt: string } | undefined;
  active: boolean;
  canSave: boolean;
}) {
  const [value, setValue] = useState("");
  const actions = useLlmKeyActions();
  const fail = (err: Error) => toast.error(err.message);
  const inputId = `llm-key-${provider.id}`;

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    actions.save.mutate(
      { provider: provider.id, key: value.trim() },
      {
        onSuccess: () => {
          setValue("");
          toast.success(`${provider.name} key saved`);
        },
        onError: fail,
      },
    );
  };

  return (
    <form onSubmit={save} className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={inputId}>{provider.name}</Label>
        {active && <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">Used by runs</span>}
      </div>
      {saved && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <KeyRound className="size-3.5 text-muted-foreground" aria-hidden />
          <span className="font-mono">••••{saved.last4}</span>
          <span className="text-xs text-muted-foreground">saved {new Date(saved.updatedAt).toLocaleDateString()}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={actions.remove.isPending}
            onClick={() => actions.remove.mutate(provider.id, { onSuccess: () => toast.success(`${provider.name} key removed`), onError: fail })}
          >
            Remove
          </Button>
        </div>
      )}
      {canSave && (
        <div className="flex max-w-md gap-2">
          <Input
            id={inputId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={saved ? "Replace with a new key" : provider.placeholder}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <Button type="submit" size="sm" variant="outline" disabled={value.trim().length < 8 || actions.save.isPending}>
            Save
          </Button>
        </div>
      )}
    </form>
  );
}
