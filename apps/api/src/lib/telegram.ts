// The API's side of the Telegram bot: reading the updates Telegram posts to /webhooks/telegram, and the
// three Bot API calls the replies need. Sending notifications lives in the worker (notify/notifier.ts).
import { randomBytes, timingSafeEqual } from "node:crypto";

/** What the webhook handles; every other update is acknowledged and ignored. */
export type TelegramUpdate =
  | { type: "start"; chatId: string; code: string | null }
  | { type: "callback"; callbackId: string; chatId: string; messageId: number; approvalId: string; approved: boolean };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" ? (v as Obj) : null);
const id = (v: unknown) => (typeof v === "number" || typeof v === "string" ? String(v) : null);

export function parseTelegramUpdate(body: unknown): TelegramUpdate | null {
  const u = obj(body);
  const msg = obj(u?.message);
  // /start links a chat. Private chats only: in a group, anyone in it could approve the owner's runs.
  if (msg && typeof msg.text === "string" && obj(msg.chat)?.type === "private") {
    const m = /^\/start(?:@\w+)?(?:\s+(\S+))?\s*$/.exec(msg.text.trim());
    const chatId = id(obj(msg.chat)?.id);
    if (m && chatId) return { type: "start", chatId, code: m[1] ?? null };
    return null;
  }
  const cb = obj(u?.callback_query);
  if (cb && typeof cb.data === "string") {
    const m = /^appr:([\w-]{1,40}):([yn])$/.exec(cb.data);
    const cbMsg = obj(cb.message);
    const chatId = id(obj(cbMsg?.chat)?.id);
    const callbackId = id(cb.id);
    if (m && chatId && callbackId && typeof cbMsg?.message_id === "number") {
      return { type: "callback", callbackId, chatId, messageId: cbMsg.message_id, approvalId: m[1]!, approved: m[2] === "y" };
    }
  }
  return null;
}

/** Telegram echoes the secret set with setWebhook in this header; compare in constant time. */
export function telegramSecretMatches(expected: string, got: string | undefined): boolean {
  if (!got) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A link code good for 15 minutes: "<expiry base36>_<random>". Fits /start's 64-char [A-Za-z0-9_-] limit. */
export const LINK_TTL_MS = 15 * 60_000;
export function newLinkCode(now = Date.now()): string {
  return `${(now + LINK_TTL_MS).toString(36)}_${randomBytes(12).toString("hex")}`;
}
export function linkCodeExpired(code: string, now = Date.now()): boolean {
  const exp = parseInt(code.split("_")[0] ?? "", 36);
  return !Number.isFinite(exp) || exp < now;
}

export interface TelegramApi {
  /** The small toast shown on the button press; Telegram keeps a spinner until it gets this. */
  answerCallback(callbackId: string, text: string): Promise<void>;
  sendMessage(chatId: string, text: string): Promise<void>;
  /** Removes the Approve/Reject buttons once the approval is answered. */
  clearButtons(chatId: string, messageId: number): Promise<void>;
}

export function telegramApi(token: string, fetchImpl: typeof fetch = fetch): TelegramApi {
  const post = async (method: string, body: unknown) => {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    // Never the URL in the error: it carries the bot token.
    if (!res.ok) throw new Error(`telegram ${method} failed: HTTP ${res.status}`);
  };
  return {
    answerCallback: (callback_query_id, text) => post("answerCallbackQuery", { callback_query_id, text }),
    sendMessage: (chat_id, text) => post("sendMessage", { chat_id, text }),
    clearButtons: (chat_id, message_id) => post("editMessageReplyMarkup", { chat_id, message_id, reply_markup: { inline_keyboard: [] } }),
  };
}
