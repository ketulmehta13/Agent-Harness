"use client";
// Template cards + their form. Used on /templates and in the empty Runs page, so a new user's first run is
// two clicks away: a card, then Run (the form opens with a working example).
import type { TaskTemplate } from "@harness/shared";
import { BookOpen, LayoutTemplate, ScrollText, Table, Terminal, Wrench, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Pill } from "@/components/status";
import { Skeleton } from "@/components/ui/skeleton";
import { useTemplates } from "@/hooks/queries";
import { cn } from "@/lib/utils";
import { TemplateDialog } from "./template-dialog";

// Icons by name (the API stores a name, not a component). Unknown names get the generic one.
const ICONS: Record<string, LucideIcon> = { wrench: Wrench, "book-open": BookOpen, "scroll-text": ScrollText, table: Table, terminal: Terminal };

export function TemplateGallery({ compact = false }: { compact?: boolean }) {
  const templates = useTemplates();
  const [open, setOpen] = useState<TaskTemplate | null>(null);
  const grid = cn("grid gap-3 sm:grid-cols-2", compact ? "xl:grid-cols-3" : "lg:grid-cols-3");

  if (templates.isLoading) {
    return (
      <div className={grid}>
        {Array.from({ length: compact ? 3 : 5 }, (_, i) => (
          <Skeleton key={i} className={compact ? "h-24" : "h-40"} />
        ))}
      </div>
    );
  }
  if (templates.error) return <p className="py-6 text-center text-muted-foreground">Couldn&apos;t load templates: {templates.error.message}</p>;
  if (!templates.data?.length) return <p className="py-6 text-center text-muted-foreground">No templates yet. The API adds the built-in ones when it starts.</p>;

  return (
    <>
      <ul className={grid}>
        {templates.data.map((t) => {
          const Icon = ICONS[t.icon] ?? LayoutTemplate;
          return (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => setOpen(t)}
                data-testid={`template-${t.id}`}
                className="surface flex h-full w-full flex-col gap-3 p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring animate-in-up"
              >
                <div className="flex w-full items-center gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-md bg-accent text-primary">
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <span className="font-semibold">{t.title}</span>
                </div>
                <p className={cn("text-muted-foreground", compact && "line-clamp-2")}>{t.description}</p>
                {!compact && (
                  <div className="mt-auto flex flex-wrap gap-1.5">
                    <Pill>{t.category}</Pill>
                    <Pill>{t.agent.allowOut.length ? "uses network" : "offline"}</Pill>
                  </div>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <TemplateDialog template={open} onOpenChange={(v) => !v && setOpen(null)} />
    </>
  );
}
