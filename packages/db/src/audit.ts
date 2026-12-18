// Audit log writer (feature 18). One function for the API and the worker, so every row has the same shape.
// `action` is one of AUDIT_ACTIONS in @harness/shared (this package doesn't depend on shared; callers do).
import { Prisma, type PrismaClient } from "@prisma/client";

type Db = Pick<PrismaClient, "auditEvent" | "user">;

export type AuditInput = {
  action: string;
  workspaceId: string | null;
  /** The user who acted; null = the harness itself (timeouts, schedules). */
  actorId: string | null;
  targetType?: string;
  targetId?: string;
  runId?: string;
  /** Small, non-secret details (secret names, never values). */
  meta?: Record<string, unknown>;
  /** For writes a retry could repeat (Temporal activities): a second row with the same key is skipped. */
  dedupeKey?: string;
};

/**
 * Appends one audit row. Awaited, not fire-and-forget: a failed write throws, so the caller can refuse
 * the action (approvals do) rather than let it happen unrecorded.
 */
export async function recordAudit(db: Db, e: AuditInput): Promise<void> {
  // Email snapshot: the row stays readable after the user is deleted or changes address.
  const actorEmail = e.actorId ? ((await db.user.findUnique({ where: { id: e.actorId }, select: { email: true } }))?.email ?? null) : null;
  const data = {
    action: e.action,
    workspaceId: e.workspaceId,
    actorId: e.actorId,
    actorEmail,
    actorType: e.actorId ? "user" : "system",
    targetType: e.targetType ?? null,
    targetId: e.targetId ?? null,
    runId: e.runId ?? null,
    meta: e.meta ? (e.meta as Prisma.InputJsonObject) : Prisma.JsonNull,
    dedupeKey: e.dedupeKey ?? null,
  };
  // createMany + skipDuplicates = INSERT ... ON CONFLICT DO NOTHING: idempotent on dedupeKey, and no
  // update path at all (the table refuses updates anyway).
  if (e.dedupeKey) await db.auditEvent.createMany({ data: [data], skipDuplicates: true });
  else await db.auditEvent.create({ data });
}
