import { log } from "@temporalio/activity";
import { prisma } from "@harness/db";
import { notifiersFromEnv, type Channel, type Notification, type NotificationKind, type Notifiers } from "../notify/notifier.js";

export type NotifyInput = {
  runId: string;
  kind: NotificationKind;
  /** approval_needed: the approval the buttons answer, and what it's for. */
  approvalId?: string;
  action?: string;
  /** run_finished: the answer. run_failed / budget_exceeded: the reason. */
  finalText?: string;
  error?: string;
};

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The message for one event. Plain text; task, answer and error are shortened. */
export function renderNotification(input: NotifyInput, task: string, webOrigin?: string): Notification {
  const link = webOrigin ? `\n\nOpen the run: ${webOrigin.replace(/\/+$/, "")}/runs/${input.runId}` : "";
  const oneLine = task.replace(/\s+/g, " ").trim();
  const taskLine = `Task: ${cut(oneLine, 200)}`;
  const shortTask = cut(oneLine, 60);
  switch (input.kind) {
    case "approval_needed":
      return {
        kind: input.kind,
        runId: input.runId,
        ...(input.approvalId ? { approvalId: input.approvalId } : {}),
        subject: `Approval needed: ${shortTask}`,
        text: `Approval needed\n${taskLine}\nAction: ${cut(input.action ?? "a risky tool call", 500)}\n\nApprove or reject below, or in the dashboard. No answer in time counts as no.${link}`,
      };
    case "run_finished":
      return {
        kind: input.kind,
        runId: input.runId,
        subject: `Run finished: ${shortTask}`,
        text: `Run finished\n${taskLine}${input.finalText ? `\n\nAnswer:\n${cut(input.finalText, 1_500)}` : ""}${link}`,
      };
    case "run_failed":
      return {
        kind: input.kind,
        runId: input.runId,
        subject: `Run failed: ${shortTask}`,
        text: `Run failed\n${taskLine}\nReason: ${cut(input.error ?? "unknown", 500)}${link}`,
      };
    case "budget_exceeded":
      return {
        kind: input.kind,
        runId: input.runId,
        subject: "Daily budget reached: run not started",
        text: `Daily budget reached: this run was not started\n${taskLine}\n${cut(input.error ?? "", 400)}${link}`,
      };
  }
}

/**
 * Tells the run's owner, on each channel they turned on and the server has configured. Idempotent (rule 2):
 * a Notification row per (run, kind, approval, channel) marks it sent, so a retry doesn't send again.
 * Never throws: a notification is never worth failing (or retrying) the run for.
 */
export async function notify(
  input: NotifyInput,
  notifiers: Notifiers = notifiersFromEnv(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ sent: Channel[] }> {
  const sent: Channel[] = [];
  try {
    const run = await prisma.run.findUnique({ where: { id: input.runId }, select: { userId: true, task: true } });
    if (!run) return { sent };
    const user = await prisma.user.findUnique({
      where: { id: run.userId },
      select: { email: true, telegramChatId: true, notifyEmail: true },
    });
    if (!user) return { sent };
    const message = renderNotification(input, run.task, env.WEB_ORIGIN?.trim() || undefined);
    const targets: [Channel, string | null][] = [
      ["telegram", notifiers.telegram ? user.telegramChatId : null],
      ["email", notifiers.email && user.notifyEmail ? user.email : null],
    ];
    for (const [channel, to] of targets) {
      if (!to) continue;
      const key = `${input.runId}:${input.kind}:${input.approvalId ?? "-"}:${channel}`;
      if (await prisma.notification.findUnique({ where: { key } })) continue;
      try {
        await notifiers[channel]!.send(to, message);
        await prisma.notification.create({ data: { key, userId: run.userId, runId: input.runId, kind: input.kind, channel } });
        sent.push(channel);
      } catch (err) {
        warn(`notify ${channel} failed`, input.runId, err);
      }
    }
  } catch (err) {
    warn("notify failed", input.runId, err);
  }
  return { sent };
}

function warn(msg: string, runId: string, err: unknown) {
  const error = err instanceof Error ? err.message : String(err);
  try {
    log.warn(msg, { runId, error });
  } catch {
    console.warn(`[worker] ${msg}: ${error}`); // outside an activity (tests, scripts)
  }
}
