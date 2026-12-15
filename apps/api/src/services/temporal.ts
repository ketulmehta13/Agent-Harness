import {
  type Client,
  ScheduleNotFoundError,
  ScheduleOverlapPolicy,
  WorkflowExecutionAlreadyStartedError,
  WorkflowIdReusePolicy,
  WorkflowNotFoundError,
} from "@temporalio/client";
import { TASK_QUEUE } from "@harness/shared";
import { approvalSignal, messageSignal, pendingApprovalQuery, stopSignal } from "@harness/worker";
import type { agentWorkflow, UserMessage } from "@harness/worker";
import { InvalidScheduleError, type RunControl, type ScheduleInfo } from "./control.js";

/** Memo stored on each schedule: who owns it and what it does (Temporal returns it on list/describe). */
type ScheduleMemo = { userId: string; task: string; agentId?: string; cron?: string; intervalSeconds?: number };

export function temporalControl(client: Client): RunControl {
  // A handle bound to one execution: signals to a finished run fail instead of reaching a newer
  // run of the same thread.
  const handle = (workflowId: string, runId: string) => client.workflow.getHandle<typeof agentWorkflow>(workflowId, runId);

  return {
    async start(req, { workflowId, thread }) {
      try {
        const h = await client.workflow.signalWithStart<typeof agentWorkflow, [UserMessage]>("agentWorkflow", {
          taskQueue: TASK_QUEUE,
          workflowId,
          args: [req],
          signal: messageSignal,
          // Same key as the start args, so a fresh workflow drops this copy (see messageSignal).
          signalArgs: [{ text: req.task, key: req.idempotencyKey }],
          // A finished one-off run must not start again for the same key; a thread may.
          workflowIdReusePolicy: thread ? WorkflowIdReusePolicy.ALLOW_DUPLICATE : WorkflowIdReusePolicy.REJECT_DUPLICATE,
        });
        return { runId: h.signaledRunId };
      } catch (err) {
        if (!(err instanceof WorkflowExecutionAlreadyStartedError)) throw err;
        // Duplicate request for a run that already finished: answer with that run.
        const d = await client.workflow.getHandle(workflowId).describe();
        return { runId: d.runId };
      }
    },

    async isActive(workflowId, runId) {
      try {
        return (await handle(workflowId, runId).describe()).status.name === "RUNNING";
      } catch (err) {
        if (err instanceof WorkflowNotFoundError) return false;
        throw err;
      }
    },

    message: (workflowId, runId, text) => handle(workflowId, runId).signal(messageSignal, { text }),
    pendingApproval: (workflowId, runId) => handle(workflowId, runId).query(pendingApprovalQuery),
    answerApproval: (workflowId, runId, approved) => handle(workflowId, runId).signal(approvalSignal, approved),
    stop: (workflowId, runId) => handle(workflowId, runId).signal(stopSignal),

    async createSchedule(s) {
      const memo: ScheduleMemo = {
        userId: s.userId,
        task: s.req.task,
        ...(s.req.agentId ? { agentId: s.req.agentId } : {}),
        ...(s.cron ? { cron: s.cron } : {}),
        ...(s.intervalSeconds ? { intervalSeconds: s.intervalSeconds } : {}),
      };
      if (!s.cron && !s.intervalSeconds) throw new Error("schedule needs cron or intervalSeconds");
      await create({
        scheduleId: s.id,
        spec: s.cron ? { cronExpressions: [s.cron] } : { intervals: [{ every: `${s.intervalSeconds!}s` as const }] },
        action: {
          type: "startWorkflow",
          workflowType: "agentWorkflow",
          args: [s.req],
          taskQueue: TASK_QUEUE,
          // Temporal appends each firing's time to this, giving every run its own workflow id.
          workflowId: s.id,
        },
        // SKIP: if the previous firing is still running, this one is dropped (no pile-up of runs).
        policies: { overlap: ScheduleOverlapPolicy.SKIP },
        memo,
      });

      async function create(opts: Parameters<typeof client.schedule.create>[0]) {
        try {
          await client.schedule.create(opts);
        } catch (err) {
          // The client rethrows the server's INVALID_ARGUMENT for a bad spec as a TypeError.
          if (err instanceof TypeError) throw new InvalidScheduleError(err.message);
          throw err;
        }
      }
    },

    async listSchedules(userId) {
      const out: ScheduleInfo[] = [];
      // Fine for a personal harness; many schedules would want a search attribute to filter server-side.
      for await (const s of client.schedule.list()) {
        const memo = s.memo as Partial<ScheduleMemo> | undefined;
        if (memo?.userId !== userId) continue;
        const next = s.info.nextActionTimes[0];
        out.push({
          id: s.scheduleId,
          task: memo.task ?? "",
          ...(memo.agentId ? { agentId: memo.agentId } : {}),
          ...(memo.cron ? { cron: memo.cron } : {}),
          ...(memo.intervalSeconds ? { intervalSeconds: memo.intervalSeconds } : {}),
          ...(next ? { nextRunAt: next.toISOString() } : {}),
          paused: s.state.paused,
        });
      }
      return out;
    },

    async scheduleOwner(id) {
      try {
        const d = await client.schedule.getHandle(id).describe();
        return (d.memo as Partial<ScheduleMemo> | undefined)?.userId ?? null;
      } catch (err) {
        if (err instanceof ScheduleNotFoundError) return null;
        throw err;
      }
    },

    deleteSchedule: (id) => client.schedule.getHandle(id).delete(),
  };
}
