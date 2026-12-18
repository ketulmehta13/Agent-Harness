import type { Prisma } from "@harness/db";
import { AUDIT_CATEGORIES, auditActionsIn, type AuditCategory } from "@harness/shared";
import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../lib/deps.js";
import { need, workspaceId } from "../lib/workspace.js";

const Query = z.object({
  category: z.enum(AUDIT_CATEGORIES as [AuditCategory, ...AuditCategory[]]).optional(),
  action: z.string().regex(/^[a-z_]+\.[a-z_]+$/).optional(),
  /** A user id, or "system" for the harness's own entries. */
  actorId: z.string().min(1).max(64).optional(),
  runId: z.string().min(1).max(200).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  cursor: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/**
 * GET /audit: the active workspace's audit log, newest first. Approvers and owners only: it shows who
 * answered which approval and who changed what, which plain members and viewers don't need.
 */
export function auditRoutes({ db }: AppDeps): Router {
  const r = Router();
  r.get("/", async (req, res) => {
    need(res, "approver");
    const q = Query.parse(req.query);
    const where: Prisma.AuditEventWhereInput = {
      workspaceId: workspaceId(res),
      ...(q.action ? { action: q.action } : q.category ? { action: { in: auditActionsIn(q.category) } } : {}),
      ...(q.actorId ? { actorId: q.actorId === "system" ? null : q.actorId } : {}),
      ...(q.runId ? { runId: q.runId } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
    };
    // Keyset paging on (createdAt, id): stable while new rows keep arriving at the top.
    const rows = await db.auditEvent.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: { id: true, action: true, actorId: true, actorEmail: true, actorType: true, targetType: true, targetId: true, runId: true, meta: true, createdAt: true },
    });
    const more = rows.length > q.limit;
    const items = more ? rows.slice(0, q.limit) : rows;
    res.json({ items, nextCursor: more ? items.at(-1)!.id : null });
  });
  return r;
}
