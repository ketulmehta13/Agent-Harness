"use client";
// Publish an agent or a workspace template to the marketplace, or a new version of it.
// Only the config is published: the API copies an allow-list of fields and refuses anything that looks like a secret.
import { LISTING_VERSION, nextVersion, type ListingKind } from "@harness/shared/marketplace";
import { Loader2, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useMarketplaceActions, useMyListings } from "@/hooks/marketplace";

export type PublishTarget = { kind: ListingKind; id: string; name: string; description: string };

export function PublishDialog({ target, onOpenChange }: { target: PublishTarget | null; onOpenChange: (open: boolean) => void }) {
  const mine = useMyListings(!!target);
  const { publish } = useMarketplaceActions();
  const existing = target ? mine.data?.find((l) => l.kind === target.kind && l.sourceId === target.id) : undefined;
  const [version, setVersion] = useState("1.0.0");
  const [description, setDescription] = useState("");
  const [notes, setNotes] = useState("");

  // Defaults once the item (and its listing, if any) is known: the next version, the last description.
  useEffect(() => {
    if (!target || mine.isLoading) return;
    setVersion(nextVersion(existing?.latestVersion ?? null));
    setDescription(existing?.description ?? target.description);
    setNotes("");
  }, [target, mine.isLoading, existing?.latestVersion, existing?.description]);

  if (!target) return null;
  const badVersion = !LISTING_VERSION.test(version);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (badVersion || !description.trim()) return;
    publish.mutate(
      { kind: target.kind, sourceId: target.id, version, description, notes },
      {
        onSuccess: () => {
          toast.success(`Published ${target.name} ${version}`);
          onOpenChange(false);
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{existing ? "Publish a new version" : "Publish to the marketplace"}</DialogTitle>
            <DialogDescription>
              Anyone signed in can find and copy {target.name}. Its prompt and settings are shared; secrets, memory and git identity never are.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="pub-version">Version</Label>
            <Input id="pub-version" value={version} onChange={(e) => setVersion(e.target.value.trim())} aria-invalid={badVersion} className="font-mono" />
            <p className="text-xs text-muted-foreground">
              {badVersion ? "Use a version like 1.0.0." : existing ? `Must be higher than ${existing.latestVersion}.` : "Like 1.0.0. Each new version must be higher."}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pub-desc">Description</Label>
            <Textarea id="pub-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What it does and when to use it" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pub-notes">What changed (optional)</Label>
            <Input id="pub-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={publish.isPending || mine.isLoading || badVersion || !description.trim()}>
              {publish.isPending ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
              Publish
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
