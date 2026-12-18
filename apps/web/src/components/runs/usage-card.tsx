"use client";
// Spend at a glance on /runs: today against the daily budget, the last 14 days, and where the money went.
import Link from "next/link";
import { Skeleton } from "@/components/ui/skeleton";
import { useUsage } from "@/hooks/queries";
import type { UsageReport } from "@/lib/api";
import { formatCost } from "@/lib/format";
import { cn } from "@/lib/utils";

export function UsageCard() {
  const usage = useUsage();
  if (usage.isLoading) return <Skeleton className="mb-4 h-36 w-full" />;
  // Spend is secondary to the run list: if it can't load, the list still shows.
  if (!usage.data) return null;
  const { today, days, agents, models, byok } = usage.data;
  return (
    <section aria-label="Spend" className="surface mb-4 grid gap-5 p-4 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_minmax(0,14rem)] animate-in-up">
      <Today today={today} byokTodayUsd={byok?.todayUsd ?? 0} />
      <Days days={days} />
      <Top agents={agents} models={models} />
    </section>
  );
}

function Today({ today, byokTodayUsd }: { today: UsageReport["today"]; byokTodayUsd: number }) {
  const cap = today.dailyBudgetUsd;
  const pct = cap === null ? 0 : cap === 0 ? 100 : Math.min(100, (today.spentTodayUsd / cap) * 100);
  const tone = today.exceeded ? "bg-danger" : pct >= 80 ? "bg-warning" : "bg-primary";
  return (
    <div className="min-w-0 space-y-2">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Today (UTC)</p>
      <p className="font-mono text-2xl font-semibold tabular-nums">
        {formatCost(today.spentTodayUsd)}
        {cap !== null && <span className="text-base font-normal text-muted-foreground"> / {formatCost(cap)}</span>}
      </p>
      {byokTodayUsd > 0 && (
        <p className="text-xs text-muted-foreground">
          + <span className="font-mono tabular-nums">{formatCost(byokTodayUsd)}</span> on your own key (not counted)
        </p>
      )}
      {cap !== null ? (
        <>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="Daily budget used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct)}
          >
            <div className={cn("h-full rounded-full transition-[width]", tone)} style={{ width: `${pct}%` }} />
          </div>
          <p className={cn("text-xs", today.exceeded ? "text-danger" : "text-muted-foreground")}>
            {today.exceeded ? `Budget reached: new runs are blocked until ${today.resetsAt.slice(11, 16)} UTC.` : "of your daily budget"}{" "}
            <Link href="/settings#budget" className="underline underline-offset-2 hover:text-foreground">
              Change
            </Link>
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          No daily budget.{" "}
          <Link href="/settings#budget" className="underline underline-offset-2 hover:text-foreground">
            Set one
          </Link>
        </p>
      )}
    </div>
  );
}

function Days({ days }: { days: UsageReport["days"] }) {
  const max = Math.max(...days.map((d) => d.costUsd));
  const total = days.reduce((s, d) => s + d.costUsd, 0);
  return (
    <div className="min-w-0 space-y-2">
      <p className="flex items-baseline justify-between text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <span>Last 14 days</span>
        <span className="font-mono normal-case tracking-normal">{formatCost(total)}</span>
      </p>
      <ol className="flex h-20 items-end gap-1" aria-label="Spend per day">
        {days.map((d) => (
          <li
            key={d.day}
            className="group relative flex h-full flex-1 items-end"
            title={`${d.day}: ${formatCost(d.costUsd)} · ${d.calls} model call${d.calls === 1 ? "" : "s"}`}
          >
            <span className="sr-only">
              {d.day}: {formatCost(d.costUsd)}
            </span>
            <div
              className={cn("w-full rounded-sm", d.costUsd > 0 ? "bg-primary/70 group-hover:bg-primary" : "bg-muted")}
              // Free calls (Groq free tier, local Ollama) still show as a sliver, so activity is visible.
              style={{ height: max > 0 && d.costUsd > 0 ? `${Math.max(6, (d.costUsd / max) * 100)}%` : d.calls > 0 ? "6%" : "3%" }}
            />
          </li>
        ))}
      </ol>
      <p className="flex justify-between font-mono text-[11px] text-muted-foreground">
        <span>{days[0]?.day.slice(5)}</span>
        <span>{days.at(-1)?.day.slice(5)}</span>
      </p>
    </div>
  );
}

function Top({ agents, models }: Pick<UsageReport, "agents" | "models">) {
  if (!agents.length && !models.length) {
    return <p className="self-center text-sm text-muted-foreground">No model calls in the last 30 days.</p>;
  }
  return (
    <div className="min-w-0 space-y-3 text-sm">
      <Breakdown title="Top agents · 30d" rows={agents.slice(0, 3).map((a) => ({ key: a.agentId ?? "none", label: a.name, cost: a.costUsd }))} />
      <Breakdown title="Top models · 30d" mono rows={models.slice(0, 3).map((m) => ({ key: m.model, label: m.model, cost: m.costUsd }))} />
    </div>
  );
}

function Breakdown({ title, rows, mono }: { title: string; rows: { key: string; label: string; cost: number }[]; mono?: boolean }) {
  return (
    <div>
      <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
      <ul className="space-y-0.5">
        {rows.map((r) => (
          <li key={r.key} className="flex justify-between gap-3">
            <span className={cn("truncate", mono && "font-mono text-[13px]")}>{r.label}</span>
            <span className="shrink-0 font-mono tabular-nums text-muted-foreground">{formatCost(r.cost)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
