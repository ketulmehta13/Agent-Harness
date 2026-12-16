"use client";
import { Moon, Plus, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { useRuns } from "@/hooks/queries";
import { shortId } from "@/lib/format";
import { NAV } from "./nav";
import { StatusDot } from "../status";

/** ⌘K / Ctrl+K: jump to a page or a recent run, start a run, switch theme. */
export function CommandMenu({ open, setOpen }: { open: boolean; setOpen: (v: boolean | ((v: boolean) => boolean)) => void }) {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const runs = useRuns({});

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);

  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Search" description="Jump to a page or a run" showCloseButton={false} className="top-[18%] translate-y-0 sm:max-w-xl">
      <CommandInput placeholder="Search pages and runs…" />
      <CommandList>
        <CommandEmpty>No results.</CommandEmpty>
        <CommandGroup heading="Go to">
          {NAV.map(({ href, label, icon: Icon }) => (
            <CommandItem key={href} onSelect={() => go(href)}>
              <Icon className="size-4" />
              {label}
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Actions">
          <CommandItem onSelect={() => go("/runs?new=1")}>
            <Plus className="size-4" />
            New run
          </CommandItem>
          <CommandItem
            onSelect={() => {
              setTheme(resolvedTheme === "dark" ? "light" : "dark");
              setOpen(false);
            }}
          >
            {resolvedTheme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
            Switch to {resolvedTheme === "dark" ? "light" : "dark"} theme
          </CommandItem>
        </CommandGroup>
        {runs.data?.items.length ? (
          <CommandGroup heading="Recent runs">
            {runs.data.items.slice(0, 8).map((r) => (
              <CommandItem key={r.id} value={`${r.task} ${r.id}`} onSelect={() => go(`/runs/${r.id}`)}>
                <StatusDot status={r.status} />
                <span className="truncate">{r.task}</span>
                <CommandShortcut className="font-mono">{shortId(r.id)}</CommandShortcut>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
      </CommandList>
    </CommandDialog>
  );
}
