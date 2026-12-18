import { budgetStatus, startOfUtcDay } from "@harness/db";
import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../lib/deps.js";
import { userId } from "../lib/middleware.js";
import { audit } from "../lib/audit.js";

const DAYS = 14;
const BREAKDOWN_DAYS = 30;

// null clears the user's own budget (back to DAILY_BUDGET_USD, or no cap). Capped at a sane maximum.
const SetBudget = z.object({ dailyBudgetUsd: z.number().min(0).max(100_000).nullable() });

/** Spend from the CostEntry ledger: today vs the budget, daily totals, and per-agent / per-model breakdowns. */
export function usageRoutes({ db }: AppDeps): Router {
  const r = Router();

  r.get("/", async (_req, res) => {
    const uid = userId(res);
    const now = new Date();
    const today = startOfUtcDay(now);
    const since = new Date(today.getTime() - (DAYS - 1) * 86_400_000);
    const breakdownSince = new Date(today.getTime() - (BREAKDOWN_DAYS - 1) * 86_400_000);

    const [budget, daily, byAgent, byModel, byok] = await Promise.all([
      budgetStatus(db, uid, now),
      // Prisma stores DateTime as UTC, so date_trunc on the raw column groups by UTC day.
      db.$queryRaw<{ day: string; costUsd: number; calls: number }[]>`
        SELECT to_char(date_trunc('day', "createdAt"), 'YYYY-MM-DD') AS day,
               SUM("costUsd")::float8 AS "costUsd", COUNT(*)::int AS calls
        FROM "CostEntry" WHERE "userId" = ${uid} AND "createdAt" >= ${since}
        GROUP BY 1 ORDER BY 1`,
      db.costEntry.groupBy({
        by: ["agentId"],
        where: { userId: uid, createdAt: { gte: breakdownSince } },
        _sum: { costUsd: true },
        _count: { _all: true },
      }),
      db.costEntry.groupBy({
        by: ["model"],
        where: { userId: uid, createdAt: { gte: breakdownSince } },
        _sum: { costUsd: true, inputTokens: true, outputTokens: true },
        _count: { _all: true },
      }),
      // Calls paid with the user's own key: part of the totals above, but not of today's budget.
      db.costEntry.aggregate({
        where: { userId: uid, byok: true, createdAt: { gte: breakdownSince } },
        _sum: { costUsd: true },
        _count: { _all: true },
      }),
    ]);
    const byokToday = await db.costEntry.aggregate({ where: { userId: uid, byok: true, createdAt: { gte: today } }, _sum: { costUsd: true } });

    // Every day in the window, zero-filled, so the chart has no gaps.
    const byDay = new Map(daily.map((d) => [d.day, d]));
    const days = Array.from({ length: DAYS }, (_, i) => {
      const day = new Date(since.getTime() + i * 86_400_000).toISOString().slice(0, 10);
      const d = byDay.get(day);
      return { day, costUsd: d?.costUsd ?? 0, calls: d?.calls ?? 0 };
    });

    const agentIds = byAgent.map((a) => a.agentId).filter((id): id is string => id !== null);
    const names = new Map(
      (await db.agent.findMany({ where: { id: { in: agentIds }, userId: uid }, select: { id: true, name: true } })).map((a) => [a.id, a.name]),
    );
    const desc = (a: { costUsd: number }, b: { costUsd: number }) => b.costUsd - a.costUsd;

    res.json({
      today: budget,
      byok: { todayUsd: byokToday._sum.costUsd ?? 0, last30DaysUsd: byok._sum.costUsd ?? 0, calls30Days: byok._count._all },
      days,
      agents: byAgent
        .map((a) => ({
          agentId: a.agentId,
          // A deleted agent's spend still counts; it just has no name any more.
          name: a.agentId ? (names.get(a.agentId) ?? "Deleted agent") : "No agent",
          costUsd: a._sum.costUsd ?? 0,
          calls: a._count._all,
        }))
        .sort(desc),
      models: byModel
        .map((m) => ({
          model: m.model,
          costUsd: m._sum.costUsd ?? 0,
          inputTokens: m._sum.inputTokens ?? 0,
          outputTokens: m._sum.outputTokens ?? 0,
          calls: m._count._all,
        }))
        .sort(desc),
    });
  });

  r.put("/budget", async (req, res) => {
    const { dailyBudgetUsd } = SetBudget.parse(req.body);
    const uid = userId(res);
    await db.user.update({ where: { id: uid }, data: { dailyBudgetUsd } });
    await audit(db, res, { action: "budget.update", workspaceId: "personal", meta: { dailyBudgetUsd } });
    res.json({ today: await budgetStatus(db, uid) });
  });

  return r;
}
