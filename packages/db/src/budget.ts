// Daily per-user budget, shared by the API (refuses POST /runs early, with a clear 402) and the worker
// (startRun refuses too, because cron and webhook runs never pass through POST /runs).
// Spend comes from the CostEntry ledger, so running runs count as they go, and helper runs are not
// double counted (the parent's Run.costUsd includes its helpers; the ledger has each call once).
// Calls paid with the user's own key (byok) are theirs to pay for, so they never count against the cap.
import type { PrismaClient } from "@prisma/client";

export type BudgetStatus = {
  spentTodayUsd: number;
  /** Null = no cap. */
  dailyBudgetUsd: number | null;
  exceeded: boolean;
  /** When the day's spend resets (next 00:00 UTC), ISO string. */
  resetsAt: string;
};

type Db = Pick<PrismaClient, "user" | "costEntry">;

export function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** DAILY_BUDGET_USD: the default cap for users who haven't set their own. Unset or empty = no cap. */
export function envDailyBudget(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.DAILY_BUDGET_USD?.trim();
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error("DAILY_BUDGET_USD must be a number >= 0");
  return n;
}

export async function spentSince(db: Db, userId: string, since: Date): Promise<number> {
  const agg = await db.costEntry.aggregate({ where: { userId, byok: false, createdAt: { gte: since } }, _sum: { costUsd: true } });
  return agg._sum.costUsd ?? 0;
}

export async function budgetStatus(db: Db, userId: string, now = new Date(), env: NodeJS.ProcessEnv = process.env): Promise<BudgetStatus> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { dailyBudgetUsd: true } });
  const cap = user?.dailyBudgetUsd ?? envDailyBudget(env);
  const day = startOfUtcDay(now);
  const spent = await spentSince(db, userId, day);
  return {
    spentTodayUsd: spent,
    dailyBudgetUsd: cap,
    // ">=": a $0 budget blocks every run; reaching the cap exactly blocks the next one.
    exceeded: cap !== null && spent >= cap,
    resetsAt: new Date(day.getTime() + 86_400_000).toISOString(),
  };
}

export function budgetMessage(s: BudgetStatus): string {
  return (
    `Daily budget reached: $${s.spentTodayUsd.toFixed(4)} spent of $${(s.dailyBudgetUsd ?? 0).toFixed(2)} today. ` +
    `New runs are blocked until ${s.resetsAt.slice(11, 16)} UTC, or raise the budget in Settings.`
  );
}
