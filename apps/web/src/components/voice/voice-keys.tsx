"use client";
// Keys for an outside voice assistant (feature 24). A key works on /voice only, as you, in this workspace.
// It's shown once, right after it's made: the API keeps only a hash.
import { Check, Copy, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useVoiceActions, useVoiceKeys } from "@/hooks/voice";
import { API_URL } from "@/lib/api";
import { timeAgo } from "@/lib/format";

export function VoiceKeys() {
  const keys = useVoiceKeys();
  const { createKey, revokeKey } = useVoiceActions();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("Jarvis");
  const [made, setMade] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const close = (o: boolean) => {
    setOpen(o);
    if (!o) {
      // The key is gone from the page once the dialog closes.
      setMade(null);
      setCopied(false);
      setName("Jarvis");
    }
  };
  const create = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    createKey.mutate(name.trim(), { onSuccess: (r) => setMade(r.key), onError: (err) => toast.error(err.message) });
  };
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => toast.error("Couldn't copy: select the key and copy it by hand"),
    );
  const revoke = (id: string, keyName: string) => {
    if (!window.confirm(`Revoke "${keyName}"? Anything using it stops working at once.`)) return;
    revokeKey.mutate(id, { onSuccess: () => toast.success("Key revoked"), onError: (err) => toast.error(err.message) });
  };

  const example = `curl -X POST ${API_URL}/voice/command \\\n  -H "Authorization: Bearer ${made ?? "hv_..."}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"text":"what is pending"}'`;

  return (
    <section className="surface p-4 sm:p-5" aria-labelledby="voice-keys">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="voice-keys" className="font-semibold">
            Voice assistant keys
          </h2>
          <p className="text-sm text-muted-foreground">For an assistant like Jarvis: it posts what you said to /voice/command and reads out the reply.</p>
        </div>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <Plus /> New key
        </Button>
      </div>

      {keys.isLoading ? (
        <Skeleton className="h-12 w-full" />
      ) : keys.error ? (
        <p className="text-sm text-destructive">Couldn&apos;t load keys: {keys.error.message}</p>
      ) : !keys.data?.items.length ? (
        <p className="text-sm text-muted-foreground">No keys yet. The page itself needs none.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {keys.data.items.map((k) => (
            <li key={k.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <KeyRound className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{k.name}</p>
                <p className="text-xs text-muted-foreground">
                  <code>{k.prefix}…</code> · made {timeAgo(k.createdAt)} · {k.lastUsedAt ? `used ${timeAgo(k.lastUsedAt)}` : "never used"}
                </p>
              </div>
              <Button size="icon-sm" variant="ghost" aria-label={`Revoke ${k.name}`} disabled={revokeKey.isPending} onClick={() => revoke(k.id, k.name)}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{made ? "Copy your key now" : "New voice key"}</DialogTitle>
            <DialogDescription>
              {made
                ? "This is the only time it's shown. It works on the voice endpoint only, as you, in this workspace."
                : "Name it after the assistant that will use it. You can revoke it any time."}
            </DialogDescription>
          </DialogHeader>
          {made ? (
            <div className="min-w-0 space-y-3">
              <div className="flex min-w-0 items-center gap-2">
                <Input readOnly value={made} aria-label="Voice key" className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
                <Button size="icon" variant="outline" aria-label="Copy key" onClick={() => void copy(made)}>
                  {copied ? <Check /> : <Copy />}
                </Button>
              </div>
              <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">{example}</pre>
            </div>
          ) : (
            <form id="new-voice-key" onSubmit={create} className="space-y-2">
              <Label htmlFor="voice-key-name">Name</Label>
              <Input id="voice-key-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus />
            </form>
          )}
          <DialogFooter>
            {made ? (
              // Separate elements (keys): reusing one <button> would turn it into the submit button mid-click,
              // and the browser's default action would then create a second key.
              <Button key="done" type="button" onClick={() => close(false)}>
                Done
              </Button>
            ) : (
              <Button key="create" type="submit" form="new-voice-key" disabled={!name.trim() || createKey.isPending}>
                {createKey.isPending && <Loader2 className="animate-spin" />} Create key
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
