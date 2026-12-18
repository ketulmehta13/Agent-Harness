import { personalWorkspaceId, recordAudit, type AuditInput, type PrismaClient } from "@harness/db";
import type { AuditAction } from "@harness/shared";
import type { Response } from "express";
import { userId } from "./middleware.js";
import { workspaceId } from "./workspace.js";

type Entry = Omit<AuditInput, "action" | "actorId" | "workspaceId"> & {
  action: AuditAction;
  /**
   * Defaults to the request's active workspace. Run actions pass the run's own; "personal" files an
   * account setting (keys, budget, notifications, connectors, schedules) under the caller's personal workspace.
   */
  workspaceId?: string | null | "personal";
};

/** Records an action by the signed-in caller. Awaited: if the row can't be written, the request fails loudly. */
export function audit(db: PrismaClient, res: Response, e: Entry): Promise<void> {
  const uid = userId(res);
  const ws = e.workspaceId === undefined ? workspaceId(res) : e.workspaceId === "personal" ? personalWorkspaceId(uid) : e.workspaceId;
  return recordAudit(db, { ...e, actorId: uid, workspaceId: ws });
}
