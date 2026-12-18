// The API's view of Temporal: everything the routes need, behind one small interface so the route
// tests can use a fake. temporal.ts implements it with the real client.
import type { RunRequest } from "@harness/shared";
import type { PendingApproval } from "@harness/worker";

export type ScheduleInput = {
  id: string;
  userId: string;
  /** The request each firing starts (source "cron"; the workflow derives a per-firing key). */
  req: RunRequest;
  cron?: string;
  intervalSeconds?: number;
};

export type ScheduleInfo = {
  id: string;
  task: string;
  agentId?: string;
  cron?: string;
  intervalSeconds?: number;
  nextRunAt?: string;
  paused: boolean;
};

/** Temporal rejected the schedule spec (e.g. "Minute is not in range [0-59]"). Maps to a 400. */
export class InvalidScheduleError extends Error {}

export interface RunControl {
  /**
   * Starts the workflow, or signals the task into it as a message if it's already running
   * (signalWithStart). `thread: true` lets a finished thread start again under the same workflow id.
   * Returns Temporal's run id for the execution that was started or signaled.
   */
  start(req: RunRequest, opts: { workflowId: string; thread: boolean }): Promise<{ runId: string }>;
  /** True while that exact execution is running (signals to it can still have an effect). */
  isActive(workflowId: string, runId: string): Promise<boolean>;
  message(workflowId: string, runId: string, text: string): Promise<void>;
  pendingApproval(workflowId: string, runId: string): Promise<PendingApproval | null>;
  answerApproval(workflowId: string, runId: string, approved: boolean): Promise<void>;
  stop(workflowId: string, runId: string): Promise<void>;
  /** Live view: the user drives the desktop; the agent waits at its next safe point. */
  takeOver(workflowId: string, runId: string): Promise<void>;
  handBack(workflowId: string, runId: string): Promise<void>;

  createSchedule(s: ScheduleInput): Promise<void>;
  listSchedules(userId: string): Promise<ScheduleInfo[]>;
  /** The owner's user id, or null when there's no such schedule. */
  scheduleOwner(id: string): Promise<string | null>;
  deleteSchedule(id: string): Promise<void>;
}
