import { Prisma, prisma, recordAudit } from "@harness/db";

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
  const run = await prisma.run.findUnique({ where: { id: a.runId }, select: { workspaceId: true } });
  await recordAudit(prisma, {
    action: "approval.request",
    workspaceId: run?.workspaceId ?? null,
    actorId: null,
    runId: a.runId,
    targetType: "approval",
    targetId: row.id,
    dedupeKey: `approval.request:${row.id}`,
    meta: { tool: a.tool, stepIndex: a.stepIndex },
  });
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
  // Closing row: approved/rejected are credited to whoever answered (the API recorded approval.decide first);
  // a timeout or a stopped run is the harness.
  const a = await prisma.approval.findUnique({
    where: { runId_stepIndex: { runId: r.runId, stepIndex: r.stepIndex } },
    select: { id: true, tool: true, decidedBy: true, decidedVia: true, run: { select: { workspaceId: true } } },
  });
  if (!a) return;
  const answered = r.status === "APPROVED" || r.status === "REJECTED";
  await recordAudit(prisma, {
    action: "approval.resolve",
    workspaceId: a.run.workspaceId,
    actorId: answered ? a.decidedBy : null,
    runId: r.runId,
    targetType: "approval",
    targetId: a.id,
    dedupeKey: `approval.resolve:${a.id}`,
    meta: { outcome: r.status, tool: a.tool, via: answered ? a.decidedVia : null },
  });
}
