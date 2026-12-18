"use client";
// One listing: what it does, the config it copies, its versions, stars. Copy puts it in the active workspace.
import { Copy, EyeOff, Loader2, Star } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Pill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useListing, useMarketplaceActions, type ListingDetail } from "@/hooks/marketplace";
import { useActiveWorkspace } from "@/hooks/workspaces";
import { timeAgo, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

export function Stars({ value, count }: { value: number | null; count: number }) {
  if (!count || value === null) return <span className="text-xs text-muted-foreground">No ratings</span>;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" aria-label={`${value} out of 5 from ${count} ratings`}>
      <Star className="size-3.5 fill-current text-amber-500" aria-hidden />
      {value.toFixed(1)} ({count})
    </span>
  );
}

function RateRow({ listing }: { listing: ListingDetail }) {
  const { rate } = useMarketplaceActions();
  const [hover, setHover] = useState(0);
  const shown = hover || listing.myRating || 0;
  return (
    <div className="flex items-center gap-2">
      <span className="text-sm text-muted-foreground">Your rating</span>
      <div className="flex" onMouseLeave={() => setHover(0)} role="radiogroup" aria-label="Rate this listing">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={listing.myRating === n}
            aria-label={`${n} star${n > 1 ? "s" : ""}`}
            disabled={rate.isPending}
            onMouseEnter={() => setHover(n)}
            onClick={() => rate.mutate({ id: listing.id, stars: n }, { onError: (e) => toast.error(e.message) })}
            className="rounded p-0.5 focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Star className={cn("size-5", n <= shown ? "fill-amber-500 text-amber-500" : "text-muted-foreground")} />
          </button>
        ))}
      </div>
    </div>
  );
}

/** The parts of the copied config worth showing before copying. */
function Preview({ kind, snapshot }: { kind: string; snapshot: Record<string, unknown> }) {
  const agent = (kind === "agent" ? snapshot : snapshot.agent) as { model?: string | null; tools?: string[]; maxSteps?: number; allowOut?: string[] } | undefined;
  const prompt = String(kind === "agent" ? (snapshot.systemPrompt ?? "") : (snapshot.prompt ?? ""));
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{kind === "agent" ? "System prompt" : "Task prompt"}</p>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs">{prompt || "(empty)"}</pre>
      {agent && (
        <div className="flex flex-wrap gap-1.5">
          <Pill className="font-mono">{agent.model ?? "default model"}</Pill>
          {agent.maxSteps !== undefined && <Pill>{plural(agent.maxSteps, "step")}</Pill>}
          <Pill>{agent.tools?.length ? plural(agent.tools.length, "tool") : "all tools"}</Pill>
          <Pill>{agent.allowOut?.length ? `network: ${agent.allowOut.join(", ")}` : "no network"}</Pill>
        </div>
      )}
    </div>
  );
}

export function ListingDialog({ id, onOpenChange }: { id: string | null; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const listing = useListing(id);
  const { copy, unpublish } = useMarketplaceActions();
  const { active, can } = useActiveWorkspace();
  const [version, setVersion] = useState("");
  useEffect(() => setVersion(listing.data?.latestVersion ?? ""), [listing.data?.latestVersion]);
  if (!id) return null;
  const l = listing.data;

  const doCopy = () => {
    if (!l) return;
    copy.mutate(
      { id: l.id, version },
      {
        onSuccess: (r) => {
          toast.success(`Copied into ${active?.name ?? "your workspace"}`);
          onOpenChange(false);
          router.push(r.kind === "agent" ? "/agents" : "/templates");
        },
        onError: (e) => toast.error(e.message),
      },
    );
  };
  const doUnpublish = () => {
    if (!l || !window.confirm(`Hide ${l.name} from the marketplace? Copies already made stay.`)) return;
    unpublish.mutate(l.id, { onSuccess: () => onOpenChange(false), onError: (e) => toast.error(e.message) });
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        {listing.isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-16" />
            <Skeleton className="h-32" />
          </div>
        ) : listing.error || !l ? (
          <>
            <DialogHeader>
              <DialogTitle>Not available</DialogTitle>
              <DialogDescription>{listing.error?.message ?? "This listing was removed."}</DialogDescription>
            </DialogHeader>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">
                {l.name}
                <Pill>{l.kind}</Pill>
                {l.unlisted && <Pill>unlisted</Pill>}
              </DialogTitle>
              <DialogDescription className="whitespace-pre-wrap">{l.description}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <Stars value={l.rating} count={l.ratingCount} />
              <span>{l.copies} {l.copies === 1 ? "copy" : "copies"}</span>
              <span>updated {timeAgo(l.updatedAt)}</span>
              {l.mine && <span className="text-primary">published by you</span>}
            </div>
            {l.snapshot && <Preview kind={l.kind} snapshot={l.snapshot} />}
            {l.versions.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Versions</p>
                <ul className="space-y-1 text-sm">
                  {l.versions.slice(0, 5).map((v) => (
                    <li key={v.version} className="flex gap-2">
                      <span className="font-mono">{v.version}</span>
                      <span className="truncate text-muted-foreground">{v.notes || timeAgo(v.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {!l.mine && <RateRow listing={l} />}
            <DialogFooter className="gap-2 sm:items-center">
              {l.mine && !l.unlisted && (
                <Button type="button" variant="ghost" onClick={doUnpublish} disabled={unpublish.isPending} className="sm:mr-auto">
                  <EyeOff className="size-4" />
                  Unpublish
                </Button>
              )}
              {l.versions.length > 1 && (
                <Select value={version} onValueChange={setVersion}>
                  <SelectTrigger className="w-full sm:w-32" aria-label="Version to copy">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {l.versions.map((v) => (
                      <SelectItem key={v.version} value={v.version}>
                        {v.version}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Button type="button" onClick={doCopy} disabled={copy.isPending || !can("member") || l.unlisted} title={can("member") ? undefined : "Viewers can't copy into this workspace"}>
                {copy.isPending ? <Loader2 className="size-4 animate-spin" /> : <Copy className="size-4" />}
                Copy to workspace
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
