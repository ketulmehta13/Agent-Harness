import { Prisma, prisma } from "@harness/db";

export type RequestApprovalInput = { runId: string; stepIndex: number; tool: string; input: unknown };

/**
 * Records a pending approval and marks the run WAITING_APPROVAL. Upsert on (runId, stepIndex), so a
 * retry returns the same row. Returns the approval id (shown in the approval_needed event).
 */
export async function requestApproval(a: RequestApprovalInput): Promise<string> {
  const input = a.input === undefined || a.input === null ? Prisma.JsonNull : (a.input as Prisma.InputJsonValue);
  const [row] = await prisma.$transaction([
    prisma.approval.upsert({
      where: { runId_stepIndex: { runId: a.runId, stepIndex: a.stepIndex } },
      create: { runId: a.runId, stepIndex: a.stepIndex, tool: a.tool, input },
      update: {},
    }),
    prisma.run.update({ where: { id: a.runId }, data: { status: "WAITING_APPROVAL" } }),
  ]);
  return row.id;
}

export type ApprovalOutcome = "APPROVED" | "REJECTED" | "TIMED_OUT" | "CANCELLED";

/** Stores the decision and puts the run back to RUNNING. Rewriting the same values on retry is harmless. */
export async function resolveApproval(r: { runId: string; stepIndex: number; status: ApprovalOutcome }): Promise<void> {
  await prisma.$transaction([
    prisma.approval.update({
      where: { runId_stepIndex: { runId: r.runId, stepIndex: r.stepIndex } },
      data: { status: r.status, decidedAt: new Date() },
    }),
    prisma.run.update({ where: { id: r.runId }, data: { status: "RUNNING" } }),
  ]);
}
