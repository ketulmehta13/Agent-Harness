import express, { Router } from "express";
import { runWorkflowId, type RunRequest } from "@harness/shared";
import type { AppDeps } from "../lib/deps.js";
import { issueTask, matchGithubSecret } from "../lib/github.js";
import { HttpError } from "../lib/http.js";
import { linkCodeExpired, parseTelegramUpdate, telegramSecretMatches, type TelegramApi, type TelegramUpdate } from "../lib/telegram.js";
import { answerApproval } from "../services/approvals.js";
import { roleForRun } from "../lib/workspace.js";
import { roleAtLeast } from "@harness/shared/workspace";

/** Mounted before express.json(): the signature is over the raw bytes, so this route parses them itself. */
export function webhookRoutes(deps: AppDeps): Router {
  const r = Router();

  r.post("/github", express.raw({ type: () => true, limit: "5mb" }), async (req, res) => {
    const secret = deps.config.githubWebhookSecret;
    if (!secret) throw new HttpError(503, "GitHub webhooks are not configured (GITHUB_WEBHOOK_SECRET)");
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const matched = matchGithubSecret({ current: secret, previous: deps.config.githubWebhookSecretPrevious }, raw, req.get("x-hub-signature-256"));
    if (!matched) throw new HttpError(401, "bad signature");
    const delivery = req.get("x-github-delivery");
    // Tells the operator GitHub still uses the old secret; when these stop, the rotation is done.
    if (matched === "previous") console.warn(`[webhook] delivery ${delivery ?? "?"} signed with GITHUB_WEBHOOK_SECRET_PREVIOUS`);
    const event = req.get("x-github-event");
    if (!delivery || !event) throw new HttpError(400, "missing X-GitHub-Delivery or X-GitHub-Event");

    // Reply first: GitHub gives up after 10 s and retries. The run starts after the response.
    res.status(200).json({ ok: true });
    const work = handleDelivery(deps, event, delivery, raw).catch((err) => console.error(`[webhook] delivery ${delivery} failed:`, err));
    deps.track?.(work);
  });

  // Telegram: /start <code> links a chat to a user; Approve/Reject buttons answer approvals.
  // Authenticated by the secret Telegram echoes back, not a JWT. Always 200 once authenticated: any
  // other status makes Telegram redeliver the same update, again and again.
  r.post("/telegram", express.json({ limit: "1mb" }), async (req, res) => {
    const tg = deps.config.telegram;
    if (!tg?.webhookSecret || !deps.telegram) throw new HttpError(503, "Telegram is not configured (TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET)");
    if (!telegramSecretMatches(tg.webhookSecret, req.get("x-telegram-bot-api-secret-token"))) throw new HttpError(401, "bad secret");
    const update = parseTelegramUpdate(req.body);
    if (update) {
      try {
        await handleTelegram(deps, deps.telegram, update);
      } catch (err) {
        console.error("[telegram] update failed:", err instanceof Error ? err.message : err);
      }
    }
    res.json({ ok: true });
  });

  return r;
}

async function handleTelegram(deps: AppDeps, tg: TelegramApi, u: TelegramUpdate): Promise<void> {
  const { db } = deps;
  if (u.type === "start") {
    const user = u.code ? await db.user.findUnique({ where: { telegramLinkCode: u.code } }) : null;
    if (!user || linkCodeExpired(u.code!)) {
      await tg.sendMessage(u.chatId, "To get notifications here, open Settings > Notifications in the dashboard and press Link Telegram.");
      return;
    }
    // One chat per user, one user per chat: a chat linked before moves to this user.
    await db.$transaction([
      db.user.updateMany({ where: { telegramChatId: u.chatId, id: { not: user.id } }, data: { telegramChatId: null } }),
      db.user.update({ where: { id: user.id }, data: { telegramChatId: u.chatId, telegramLinkCode: null } }),
    ]);
    await tg.sendMessage(u.chatId, `Linked to ${user.email}. You'll get approval requests and run results here.`);
    return;
  }

  // The button press counts only from a linked chat whose user is an approver (or owner) in the run's
  // workspace: the callback data alone (an approval id) is not proof of anything.
  const approval = await db.approval.findUnique({ where: { id: u.approvalId }, include: { run: true } });
  const chatUser = approval ? await db.user.findFirst({ where: { telegramChatId: u.chatId }, select: { id: true } }) : null;
  const role = approval && chatUser ? await roleForRun(db, chatUser.id, approval.run) : null;
  if (!approval || !chatUser || !roleAtLeast(role, "approver")) {
    await tg.answerCallback(u.callbackId, "This chat can't answer that approval.");
    return;
  }
  try {
    await answerApproval(deps, approval.run, approval.id, u.approved, { userId: chatUser.id, via: "telegram" });
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    await tg.answerCallback(u.callbackId, `Not applied: ${err.message}.`);
    await tg.clearButtons(u.chatId, u.messageId).catch(() => undefined);
    return;
  }
  await tg.answerCallback(u.callbackId, u.approved ? "Approved." : "Rejected.");
  await tg.clearButtons(u.chatId, u.messageId).catch(() => undefined);
}

async function handleDelivery(deps: AppDeps, event: string, delivery: string, raw: Buffer): Promise<void> {
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    console.warn(`[webhook] delivery ${delivery}: body is not JSON (set the webhook content type to application/json)`);
    return;
  }
  const action = (payload as { action?: unknown } | null)?.action;
  const label = typeof action === "string" ? `${event}.${action}` : event;
  const task = issueTask(event, payload);
  if (!task) {
    // ping, other events, other issue actions: acknowledged, nothing to do. Logged so a missing run is explainable.
    console.log(`[webhook] delivery ${delivery}: ${label} ignored (only issues.opened starts a run)`);
    return;
  }

  const agentId = deps.config.githubWebhookAgentId;
  const agent = agentId ? await deps.db.agent.findUnique({ where: { id: agentId } }) : null;
  if (!agent) {
    console.warn(`[webhook] delivery ${delivery}: GITHUB_WEBHOOK_AGENT_ID is unset or not an agent; no run started`);
    return;
  }

  // The delivery id is the idempotency key: GitHub redelivering it maps to the same run.
  const key = `github:${delivery}`;
  if (await deps.db.run.findUnique({ where: { idempotencyKey: key } })) {
    console.log(`[webhook] delivery ${delivery}: already handled`);
    return;
  }
  const req: RunRequest = { source: "webhook", userId: agent.userId, task, idempotencyKey: key, agentId: agent.id };
  const { runId } = await deps.control.start(req, { workflowId: runWorkflowId(key), thread: false });
  console.log(`[webhook] delivery ${delivery}: started run ${runId}`);
}
