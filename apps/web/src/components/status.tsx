import type { RunStatus } from "@harness/shared";
import { cn } from "@/lib/utils";

const STATUS: Record<RunStatus, { label: string; dot: string; pulse?: boolean }> = {
  QUEUED: { label: "Queued", dot: "bg-muted-foreground" },
  RUNNING: { label: "Running", dot: "bg-primary", pulse: true },
  WAITING_APPROVAL: { label: "Needs approval", dot: "bg-warning", pulse: true },
  IDLE: { label: "Idle", dot: "bg-muted-foreground" },
  TAKEN_OVER: { label: "Taken over", dot: "bg-warning", pulse: true },
  COMPLETED: { label: "Completed", dot: "bg-success" },
  FAILED: { label: "Failed", dot: "bg-danger" },
  CANCELLED: { label: "Cancelled", dot: "bg-muted-foreground" },
};

export function StatusDot({ status, className }: { status: RunStatus; className?: string }) {
  const s = STATUS[status];
  return (
    <span className={cn("relative inline-flex size-2 shrink-0", className)} aria-hidden>
      {s.pulse && <span className={cn("absolute inset-0 animate-ping rounded-full opacity-60", s.dot)} />}
      <span className={cn("relative inline-flex size-2 rounded-full", s.dot)} />
    </span>
  );
}

export function StatusLabel({ status }: { status: RunStatus }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <StatusDot status={status} />
      {STATUS[status].label}
    </span>
  );
}

/** Small pill: --accent background, --primary text (Archly badge style). */
export function Pill({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-primary", className)}>{children}</span>;
}

// Tool names get a stable technical accent (the brief's HTTP-method palette).
const TOOL_TONE: Record<string, string> = {
  bash: "text-tone-blue",
  read_file: "text-tone-green",
  write_file: "text-tone-violet",
  git_push: "text-tone-red",
  send_to_user: "text-primary",
  spawn_helper: "text-tone-amber",
};

export function ToolBadge({ name }: { name: string }) {
  return <span className={cn("code-chip font-medium", TOOL_TONE[name] ?? "text-muted-foreground")}>{name}</span>;
}
