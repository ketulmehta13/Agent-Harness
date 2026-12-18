import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { RunRequest } from "@harness/shared";
import type { AppDeps } from "../lib/deps.js";
import { HttpError, notFound } from "../lib/http.js";
import { InvalidScheduleError } from "../services/control.js";
import { userId } from "../lib/middleware.js";
import { audit } from "../lib/audit.js";

// 5- or 6-field cron, or a macro. Temporal does the full validation; this catches obvious typos early.
const CRON = /^(@(yearly|annually|monthly|weekly|daily|hourly)|(\S+\s+){4,5}\S+)$/;

const CreateSchedule = z
  .object({
    task: z.string().trim().min(1).max(20_000),
    agentId: z.string().min(1).optional(),
    cron: z.string().trim().regex(CRON, "not a cron expression").optional(),
    /** At least a minute: each firing is a full agent run. */
    intervalSeconds: z.number().int().min(60).max(365 * 24 * 3600).optional(),
  })
  .refine((s) => (s.cron === undefined) !== (s.intervalSeconds === undefined), { message: "give exactly one of cron or intervalSeconds" });

export function scheduleRoutes({ db, control }: AppDeps): Router {
  const r = Router();

  r.get("/", async (_req, res) => {
    res.json({ items: await control.listSchedules(userId(res)) });
  });

  r.post("/", async (req, res) => {
    const body = CreateSchedule.parse(req.body);
    const uid = userId(res);
    if (body.agentId && !(await db.agent.findFirst({ where: { id: body.agentId, userId: uid } }))) throw notFound("agent");
    const id = `sched-${randomUUID()}`;
    const runReq: RunRequest = {
      source: "cron",
      userId: uid,
      task: body.task,
      // Placeholder: the workflow replaces it with its per-firing workflow id.
      idempotencyKey: `schedule:${id}`,
      ...(body.agentId ? { agentId: body.agentId } : {}),
    };
    try {
      await control.createSchedule({
        id,
        userId: uid,
        req: runReq,
        ...(body.cron ? { cron: body.cron } : {}),
        ...(body.intervalSeconds ? { intervalSeconds: body.intervalSeconds } : {}),
      });
    } catch (err) {
      if (err instanceof InvalidScheduleError) throw new HttpError(400, `invalid schedule: ${err.message}`);
      throw err;
    }
    await audit(db, res, { action: "schedule.create", workspaceId: "personal", targetType: "schedule", targetId: id, meta: { cron: body.cron ?? null, intervalSeconds: body.intervalSeconds ?? null, task: body.task.slice(0, 200) } });
    res.status(201).json({ id });
  });

  r.delete("/:id", async (req, res) => {
    const id = req.params.id!;
    if ((await control.scheduleOwner(id)) !== userId(res)) throw notFound("schedule");
    await control.deleteSchedule(id);
    await audit(db, res, { action: "schedule.delete", workspaceId: "personal", targetType: "schedule", targetId: id });
    res.status(204).end();
  });

  return r;
}
