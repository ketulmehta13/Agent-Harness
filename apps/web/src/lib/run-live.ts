// Live run state folded from SSE events: status, cost and the pending approval.
import type { RunEvent, RunStatus } from "@harness/shared";

export type Live = {
  status?: RunStatus;
  costUsd?: number;
  approval?: { approvalId: string; action: string } | null;
};

export function foldLive(live: Live, e: RunEvent): Live {
  switch (e.type) {
    case "status":
      // Leaving WAITING_APPROVAL means the pending approval was answered (or timed out).
      return { ...live, status: e.status, ...(e.status !== "WAITING_APPROVAL" ? { approval: null } : {}) };
    case "approval_needed":
      return { ...live, approval: { approvalId: e.approvalId, action: e.action } };
    case "usage":
      return { ...live, costUsd: e.costUsd };
    default:
      return live;
  }
}

export const TERMINAL: RunStatus[] = ["COMPLETED", "FAILED", "CANCELLED"];
export const isActive = (s: RunStatus) => !TERMINAL.includes(s);
