import type { PrismaClient, RunStatus } from "@harness/db";
import type { RunControl } from "./control.js";

/** Statuses that claim a workflow is still alive in Temporal. */
const ACTIVE: RunStatus[] = ["QUEUED", "RUNNING", "WAITING_APPROVAL", "IDLE", "TAKEN_OVER"];

export const LOST_ERROR =
  "workflow no longer exists in Temporal (the server was restarted without persistence, or the workflow was terminated)";

type RunRow = { id: string; workflowId: string; status: RunStatus };

/**
 * The worker writes a run's final status from inside the workflow. If the workflow disappears
 * (dev Temporal restarted in memory, terminated from the Temporal UI), nothing ever does, and the
 * run stays "Idle"/"Running" forever. On read, ask Temporal; if it definitely says "not running",
 * mark the run FAILED and close its pending approvals.
 *
 * Returns true when it changed the run. Never marks on doubt: if Temporal is unreachable,
 * isActive throws and the run is left alone.
 */
export async function failIfLost(db: PrismaClient, control: RunControl, run: RunRow): Promise<boolean> {
  if (!ACTIVE.includes(run.status)) return false;
  let active: boolean;
  try {
    active = await control.isActive(run.workflowId, run.id);
  } catch {
    return false;
  }
  if (active) return false;

  const now = new Date();
  return db.$transaction(async (tx) => {
    // Conditional on the status: if the worker finished the run meanwhile, its result wins.
    const { count } = await tx.run.updateMany({
      where: { id: run.id, status: { in: ACTIVE } },
      data: { status: "FAILED", error: LOST_ERROR, finishedAt: now },
    });
    if (count === 0) return false;
    await tx.approval.updateMany({ where: { runId: run.id, status: "PENDING" }, data: { status: "CANCELLED", decidedAt: now } });
    return true;
  });
}

/** failIfLost for a page of runs; only active ones cost a Temporal call. */
export async function failLostRuns(db: PrismaClient, control: RunControl, runs: RunRow[]): Promise<Set<string>> {
  const changed = await Promise.all(runs.map(async (r) => ((await failIfLost(db, control, r)) ? r.id : null)));
  return new Set(changed.filter((id): id is string => id !== null));
}
