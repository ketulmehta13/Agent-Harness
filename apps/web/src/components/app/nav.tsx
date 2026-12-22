"use client";
// Mic and Store icons go back in this import when Voice / Marketplace return to the menu.
import { Bot, Brain, CalendarClock, Inbox, LayoutTemplate, PlayCircle, Plug, ScrollText, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

// HIDDEN (2026-12-22): Marketplace and Voice are out of the menu and the ⌘K list (both use NAV) because
// few users need them yet. Their pages, API routes and tests stay: /marketplace and /voice still open by URL.
// To show them again, uncomment the two lines below and restore the Mic and Store imports.
export const NAV = [
  { href: "/runs", label: "Runs", icon: PlayCircle },
  { href: "/templates", label: "Templates", icon: LayoutTemplate },
  // { href: "/marketplace", label: "Marketplace", icon: Store },
  { href: "/messages", label: "Messages", icon: Inbox },
  // { href: "/voice", label: "Voice", icon: Mic },
  { href: "/agents", label: "Agents", icon: Bot },
  { href: "/connectors", label: "Connectors", icon: Plug },
  { href: "/memory", label: "Memory", icon: Brain },
  { href: "/schedules", label: "Schedules", icon: CalendarClock },
  { href: "/audit", label: "Audit log", icon: ScrollText },
  { href: "/settings", label: "Settings", icon: Settings },
] as const;

export function Nav({ onNavigate }: { onNavigate?: () => void }) {
  const path = usePathname();
  return (
    <nav className="flex flex-col gap-0.5" aria-label="Main">
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = path === href || path.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            onClick={() => onNavigate?.()}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-9 items-center gap-2.5 rounded-md px-2.5 text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground",
              active && "bg-accent font-medium text-primary hover:bg-accent hover:text-primary",
            )}
          >
            <Icon className="size-4" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
