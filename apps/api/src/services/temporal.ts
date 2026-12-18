import {
  type Client,
  type WorkflowHandle,
  ScheduleNotFoundError,
  ScheduleOverlapPolicy,
  WorkflowExecutionAlreadyStartedError,
  WorkflowIdReusePolicy,
  WorkflowNotFoundError,
} from "@temporalio/client";
import { TASK_QUEUE } from "@harness/shared";
import { approvalSignal, handBackSignal, messageSignal, pendingApprovalQuery, stopSignal, takeOverSignal } from "@harness/worker";
import type { agentWorkflow, UserMessage } from "@harness/worker";
import { InvalidScheduleError, type RunControl, type ScheduleInfo } from "./control.js";

type AgentHandle = WorkflowHandle<typeof agentWorkflow>;

/** Memo stored on each schedule: who owns it and what it does (Temporal returns it on list/describe). */
type ScheduleMemo = { userId: string; task: string; agentId?: string; cron?: string; intervalSeconds?: number };

export function temporalControl(client: Client): RunControl {
  // A run can span several workflow executions (continueAsNew after compaction), all sharing the
  // workflow id; our run id is the first one's. Signals and queries must reach the chain's current
  // execution, but never a newer run of the same thread (a different chain). Temporal's handle
  // option `firstExecutionRunId` doesn't apply to signals or queries, so check the chain ourselves.
  const firstRunId = async (workflowId: string, runId?: string) => {
    const d = await client.workflow.getHandle(workflowId, runId).describe();
    return d.raw.workflowExecutionInfo?.firstRunId || d.runId;
  };
  const current = async (workflowId: string, runId: string) => {
    try {
      const d = await client.workflow.getHandle(workflowId).describe();
      const firstRunId = d.raw.workflowExecutionInfo?.firstRunId || d.runId;
      if (firstRunId !== runId || d.status.name !== "RUNNING") return null;
      return client.workflow.getHandle<typeof agentWorkflow>(workflowId, d.runId);
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) return null;
      throw err;
    }
  };
  /** Runs `fn` on the current execution; once more if it continued-as-new in between. */
  const onCurrent = async <T>(workflowId: string, runId: string, fn: (h: AgentHandle) => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const h = await current(workflowId, runId);
      if (!h) throw new WorkflowNotFoundError("run is not active", workflowId, runId);
      try {
        return await fn(h);
      } catch (err) {
        if (!(err instanceof WorkflowNotFoundError) || attempt > 0) throw err;
      }
    }
  };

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
        // A message to a running thread may land on a continued execution: report the run's own
        // (first) id, which is the Run row's id.
        return { runId: await firstRunId(workflowId, h.signaledRunId) };
      } catch (err) {
        if (!(err instanceof WorkflowExecutionAlreadyStartedError)) throw err;
        // Duplicate request for a run that already finished: answer with that run.
        return { runId: await firstRunId(workflowId) };
      }
    },

    isActive: async (workflowId, runId) => (await current(workflowId, runId)) !== null,

    message: (workflowId, runId, text) => onCurrent(workflowId, runId, (h) => h.signal(messageSignal, { text })),
    pendingApproval: (workflowId, runId) => onCurrent(workflowId, runId, (h) => h.query(pendingApprovalQuery)),
    answerApproval: (workflowId, runId, approved) => onCurrent(workflowId, runId, (h) => h.signal(approvalSignal, approved)),
    stop: (workflowId, runId) => onCurrent(workflowId, runId, (h) => h.signal(stopSignal)),
    takeOver: (workflowId, runId) => onCurrent(workflowId, runId, (h) => h.signal(takeOverSignal)),
    handBack: (workflowId, runId) => onCurrent(workflowId, runId, (h) => h.signal(handBackSignal)),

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
