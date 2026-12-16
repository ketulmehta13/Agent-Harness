import { cn } from "@/lib/utils";

/** Mark + wordmark. The mark is a small blueprint grid tile in the brand colour. */
export function Logo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2 font-semibold tracking-tight", className)}>
      <span className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground">
        <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
          <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
          <path d="M2.5 8h11M8 2.5v11" />
        </svg>
      </span>
      {!compact && <span className="text-[15px]">Agent Harness</span>}
    </span>
  );
}
