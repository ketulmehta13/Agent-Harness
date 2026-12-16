"use client";
import { Check, ShieldAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ApprovalBanner({ action, busy, onDecide }: { action: string; busy: boolean; onDecide: (approved: boolean) => void }) {
  return (
    <div role="alert" className="surface-float flex flex-col gap-3 border-warning/50 p-4 animate-in-up sm:flex-row sm:items-center">
      <ShieldAlert className="size-5 shrink-0 text-warning" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium">The agent is waiting for your approval</p>
        <p className="truncate font-mono text-xs text-muted-foreground" title={action}>
          {action}
        </p>
      </div>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={() => onDecide(false)} disabled={busy}>
          <X className="size-4" />
          Reject
        </Button>
        <Button size="sm" onClick={() => onDecide(true)} disabled={busy}>
          <Check className="size-4" />
          Approve
        </Button>
      </div>
    </div>
  );
}
