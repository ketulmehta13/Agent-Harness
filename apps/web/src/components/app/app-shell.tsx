"use client";
import { Menu, Search } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Logo } from "../logo";
import { ThemeToggle } from "../theme-toggle";
import { CommandMenu } from "./command-menu";
import { Nav } from "./nav";
import { UserMenu } from "./user-menu";
import { WorkspaceSwitcher } from "./workspace-switcher";

export function AppShell({ email, children }: { email: string; children: React.ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  const [command, setCommand] = useState(false);
  return (
    <div className="flex min-h-dvh">
      {/* Sidebar: desktop only; a drawer on small screens. */}
      <aside className="sticky top-0 hidden h-dvh w-56 shrink-0 flex-col gap-6 border-r bg-surface p-3 backdrop-blur-md md:flex">
        <Link href="/runs" className="px-1.5 pt-1.5">
          <Logo />
        </Link>
        <WorkspaceSwitcher />
        <Nav />
      </aside>
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent side="left" className="w-64 gap-6 p-3">
          <SheetTitle className="px-1.5 pt-1.5">
            <Logo />
          </SheetTitle>
          <WorkspaceSwitcher onNavigate={() => setDrawer(false)} />
          <Nav onNavigate={() => setDrawer(false)} />
        </SheetContent>
      </Sheet>

      {/* overflow-x-clip (not hidden, which would break the sticky header): no wide child, e.g. a
          terminal mid-resize, can push the top bar's controls off-screen. */}
      <div className="flex min-w-0 flex-1 flex-col overflow-x-clip">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-surface px-3 backdrop-blur-md sm:px-4">
          <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open menu" onClick={() => setDrawer(true)}>
            <Menu className="size-4" />
          </Button>
          <button
            type="button"
            onClick={() => setCommand(true)}
            className="flex h-9 w-full max-w-sm items-center gap-2 rounded-md border bg-card px-3 text-muted-foreground transition-colors duration-150 hover:border-input"
          >
            <Search className="size-4" />
            <span className="flex-1 text-left">Search…</span>
            <kbd className="hidden rounded border bg-muted px-1.5 font-mono text-[11px] sm:inline">⌘K</kbd>
          </button>
          <div className="ml-auto flex items-center gap-1">
            <ThemeToggle />
            <UserMenu email={email} />
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 p-4 sm:p-6">{children}</main>
      </div>
      <CommandMenu open={command} setOpen={setCommand} />
    </div>
  );
}
