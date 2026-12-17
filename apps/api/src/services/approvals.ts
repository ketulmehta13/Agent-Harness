import type { PrismaClient, Run } from "@harness/db";
import { conflict, notFound } from "../lib/http.js";
import type { RunControl } from "./control.js";
import { failIfLost } from "./reconcile.js";

export type DecidedVia = "web" | "telegram";

/**
 * Answers one approval of a run the caller already owns. Shared by the dashboard and Telegram, so both
 * apply the same checks. Throws HttpError (404/409) when the answer can't apply.
 */
export async function answerApproval(
  deps: { db: PrismaClient; control: RunControl },
  run: Run,
  approvalId: string,
  approved: boolean,
  by: { userId: string; via: DecidedVia },
): Promise<void> {
  const { db, control } = deps;
  const approval = await db.approval.findFirst({ where: { id: approvalId, runId: run.id } });
  if (!approval) throw notFound("approval");
  if (approval.status !== "PENDING") throw conflict(`approval already ${approval.status.toLowerCase()}`);
  if (!(await control.isActive(run.workflowId, run.id))) {
    await failIfLost(db, control, run);
    throw conflict("run is not active");
  }
  // The approval signal carries only yes/no and applies to whatever is pending, so make sure
  // that's this approval: a stale click (old page, old Telegram message) must not approve a different call.
  const pending = await control.pendingApproval(run.workflowId, run.id);
  if (pending?.approvalId !== approval.id) throw conflict("the run is not waiting on this approval");
  await control.answerApproval(run.workflowId, run.id, approved);
  // Who and how; the worker writes status and decidedAt when the workflow applies the signal.
  await db.approval.update({ where: { id: approval.id }, data: { decidedBy: by.userId, decidedVia: by.via } });
}
