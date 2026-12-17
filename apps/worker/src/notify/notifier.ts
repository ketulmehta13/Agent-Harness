// Notifications to the run's owner: what happened, never secrets. Plain text only (no Telegram markdown or
// HTML), so text from a task or an error can't turn into formatting or links that look like ours.
import nodemailer from "nodemailer";

export type NotificationKind = "approval_needed" | "run_finished" | "run_failed" | "budget_exceeded";

export type Notification = {
  kind: NotificationKind;
  runId: string;
  /** Plain-text message. */
  text: string;
  /** Short subject line (email). */
  subject: string;
  /** Set for approval_needed: Telegram shows Approve/Reject buttons for it. */
  approvalId?: string;
};

export type Channel = "telegram" | "email";

export interface Notifier {
  readonly channel: Channel;
  /** `to` is a Telegram chat id or an email address. Throws when the provider refuses. */
  send(to: string, n: Notification): Promise<void>;
}

type Fetch = typeof fetch;

export class TelegramNotifier implements Notifier {
  readonly channel = "telegram";
  constructor(
    private readonly token: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  async send(chatId: string, n: Notification): Promise<void> {
    const body: Record<string, unknown> = {
      chat_id: chatId,
      text: n.text.slice(0, 4_000), // Telegram's limit is 4096
      link_preview_options: { is_disabled: true },
    };
    if (n.approvalId) {
      // callback_data is at most 64 bytes: "appr:<cuid>:y" is ~32.
      body.reply_markup = {
        inline_keyboard: [
          [
            { text: "Approve", callback_data: `appr:${n.approvalId}:y` },
            { text: "Reject", callback_data: `appr:${n.approvalId}:n` },
          ],
        ],
      };
    }
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    // The error message never includes the URL: it carries the bot token.
    if (!res.ok) throw new Error(`telegram sendMessage failed: HTTP ${res.status}`);
  }
}

/** Minimal surface of a nodemailer transport, so tests can pass a fake. */
export type MailTransport = { sendMail(m: { from: string; to: string; subject: string; text: string }): Promise<unknown> };

export class EmailNotifier implements Notifier {
  readonly channel = "email";
  constructor(
    private readonly transport: MailTransport,
    private readonly from: string,
  ) {}

  async send(to: string, n: Notification): Promise<void> {
    await this.transport.sendMail({ from: this.from, to, subject: n.subject, text: n.text });
  }
}

export type Notifiers = { telegram?: Notifier; email?: Notifier };

/** TELEGRAM_BOT_TOKEN turns on Telegram; SMTP_URL (+ SMTP_FROM) turns on email. Neither set = no notifications. */
export function notifiersFromEnv(env: NodeJS.ProcessEnv = process.env): Notifiers {
  const out: Notifiers = {};
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (token) out.telegram = new TelegramNotifier(token);
  const smtp = env.SMTP_URL?.trim();
  if (smtp) out.email = new EmailNotifier(nodemailer.createTransport(smtp), env.SMTP_FROM?.trim() || "Agent Harness <harness@localhost>");
  return out;
}
