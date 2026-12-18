"use client";
// Sidebar workspace switcher (feature 16): pick the active workspace, make a new one, open its members page.
import { Check, ChevronsUpDown, Plus, Users } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useActiveWorkspace, useSwitchWorkspace, useWorkspaceActions, useWorkspaces } from "@/hooks/workspaces";

export function WorkspaceSwitcher({ onNavigate }: { onNavigate?: () => void }) {
  const list = useWorkspaces();
  const { active } = useActiveWorkspace();
  const switchTo = useSwitchWorkspace();
  const [creating, setCreating] = useState(false);

  if (list.isLoading) return <Skeleton className="h-10 w-full" />;
  if (!active) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md border bg-card px-2.5 py-2 text-left transition-colors duration-150 hover:border-input"
            aria-label={`Workspace: ${active.name}. Switch workspace`}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{active.name}</span>
              <span className="block text-[11px] capitalize text-muted-foreground">{active.personal ? "Only you" : active.role}</span>
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuLabel className="text-xs text-muted-foreground">Workspaces</DropdownMenuLabel>
          {list.data?.items.map((w) => (
            <DropdownMenuItem
              key={w.id}
              onSelect={() => {
                if (w.id !== active.id) {
                  switchTo(w);
                  toast(`Switched to ${w.name}`);
                }
                onNavigate?.();
              }}
            >
              <span className="min-w-0 flex-1 truncate">{w.name}</span>
              <span className="text-[11px] capitalize text-muted-foreground">{w.personal ? "personal" : w.role}</span>
              {w.id === active.id && <Check className="size-3.5" aria-label="active" />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href="/workspace" onClick={() => onNavigate?.()}>
              <Users className="size-3.5" aria-hidden /> Members and invites
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setCreating(true)}>
            <Plus className="size-3.5" aria-hidden /> New workspace
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <NewWorkspaceDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}

function NewWorkspaceDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [name, setName] = useState("");
  const { create } = useWorkspaceActions();
  const switchTo = useSwitchWorkspace();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    create.mutate(name.trim(), {
      onSuccess: (ws) => {
        switchTo(ws);
        setName("");
        onOpenChange(false);
        toast.success(`${ws.name} created. Invite people from Members and invites.`);
      },
      onError: (err) => toast.error(err.message),
    });
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New workspace</DialogTitle>
            <DialogDescription>A shared space for a team: its agents, runs and templates. You&apos;ll be its owner.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="ws-name">Name</Label>
            <Input id="ws-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Acme platform team" autoFocus />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
