"use client";
// Marketplace: agents and templates people published. Search, filter, open one, copy it into this workspace.
import { Bot, LayoutTemplate, Search, Store } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { ListingDialog, Stars } from "@/components/marketplace/listing-dialog";
import { EmptyState, PageHeader } from "@/components/page-header";
import { Pill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useListings, type Browse } from "@/hooks/marketplace";

export default function MarketplacePage() {
  const [b, setB] = useState<Browse>({ q: "", kind: "all", sort: "popular", mine: false });
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  // Typing shouldn't fire a request per key: the deferred value lags behind while the list is busy.
  const query = useDeferredValue(b);
  const list = useListings(query, page);
  const set = <K extends keyof Browse>(k: K, v: Browse[K]) => {
    setB((x) => ({ ...x, [k]: v }));
    setPage(0);
  };
  const filtered = b.q.trim() !== "" || b.kind !== "all" || b.mine;

  return (
    <>
      <PageHeader title="Marketplace" description="Agents and templates others published. Copy one into your workspace and run it." />
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={b.q} onChange={(e) => set("q", e.target.value)} placeholder="Search by name or description" className="pl-8" aria-label="Search the marketplace" />
        </div>
        <div className="grid grid-cols-3 gap-2 sm:flex">
          <Select value={b.kind} onValueChange={(v) => set("kind", v as Browse["kind"])}>
            <SelectTrigger className="w-full sm:w-32" aria-label="Kind">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All kinds</SelectItem>
              <SelectItem value="agent">Agents</SelectItem>
              <SelectItem value="template">Templates</SelectItem>
            </SelectContent>
          </Select>
          <Select value={b.sort} onValueChange={(v) => set("sort", v as Browse["sort"])}>
            <SelectTrigger className="w-full sm:w-36" aria-label="Sort">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="popular">Popular</SelectItem>
              <SelectItem value="new">Newest</SelectItem>
            </SelectContent>
          </Select>
          <Button variant={b.mine ? "secondary" : "outline"} onClick={() => set("mine", !b.mine)} aria-pressed={b.mine}>
            Mine
          </Button>
        </div>
      </div>

      {list.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      ) : list.error ? (
        <p className="py-10 text-center text-muted-foreground">Couldn&apos;t load the marketplace: {list.error.message}</p>
      ) : !list.data?.items.length ? (
        <EmptyState
          icon={<Store className="size-5" />}
          title={filtered ? "Nothing matches" : "Nothing published yet"}
          description={filtered ? "Try other words or clear the filters." : "Publish an agent from the Agents page, or one of your own templates, and it shows up here."}
        />
      ) : (
        <>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.data.items.map((l) => {
              const Icon = l.kind === "agent" ? Bot : LayoutTemplate;
              return (
                <li key={l.id}>
                  <button
                    type="button"
                    onClick={() => setOpen(l.id)}
                    data-testid={`listing-${l.id}`}
                    className="surface flex h-full w-full flex-col gap-3 p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring animate-in-up"
                  >
                    <div className="flex w-full items-center gap-3">
                      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-accent text-primary">
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1 truncate font-semibold">{l.name}</span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">{l.latestVersion}</span>
                    </div>
                    <p className="line-clamp-2 text-muted-foreground">{l.description}</p>
                    <div className="mt-auto flex flex-wrap items-center gap-2">
                      <Pill>{l.kind}</Pill>
                      {l.unlisted && <Pill>unlisted</Pill>}
                      <Stars value={l.rating} count={l.ratingCount} />
                      <span className="ml-auto text-xs text-muted-foreground">{l.copies} {l.copies === 1 ? "copy" : "copies"}</span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
          {(page > 0 || list.data.hasMore) && (
            <div className="mt-4 flex justify-center gap-2">
              <Button variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button variant="outline" disabled={!list.data.hasMore} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          )}
        </>
      )}
      <ListingDialog id={open} onOpenChange={(v) => !v && setOpen(null)} />
    </>
  );
}
