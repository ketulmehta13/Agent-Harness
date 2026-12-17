import { describe, expect, it } from "vitest";
import { linkCodeExpired, newLinkCode, parseTelegramUpdate } from "../src/lib/telegram.js";
import { call, insertRun, setupApi, signUp, type Ctx } from "./helpers.js";

const TG_SECRET = "tg-secret-123";
const ctx = setupApi({ telegram: { botToken: "123:abc", webhookSecret: TG_SECRET, botUsername: "harness_bot" }, emailNotifications: true });

const tgPost = (c: Ctx, body: unknown, secret: string | null = TG_SECRET) =>
  call(c, "POST", "/webhooks/telegram", { body, headers: secret ? { "X-Telegram-Bot-Api-Secret-Token": secret } : {} });
const start = (chatId: number, text: string) => ({ update_id: 1, message: { message_id: 1, text, chat: { id: chatId, type: "private" } } });
const press = (chatId: number, data: string) => ({
  update_id: 2,
  callback_query: { id: "cb1", data, message: { message_id: 55, chat: { id: chatId, type: "private" } } },
});

/** A user whose Telegram chat 900 is linked, with a run waiting on approval ap1. */
async function waitingRun(c: Ctx) {
  const { token, userId } = await signUp(c);
  await c.db.user.update({ where: { id: userId }, data: { telegramChatId: "900" } });
  await insertRun(c, userId, { id: "r1", status: "WAITING_APPROVAL" });
  await c.db.approval.create({ data: { id: "ap1", runId: "r1", stepIndex: 2, tool: "git_push" } });
  c.control.state.pending = { approvalId: "ap1", tool: "git_push", input: {}, requestedAtMs: 0, timeoutMs: 1 };
  return { token, userId };
}

describe("notification settings", () => {
  it("shows what the server offers and saves the email choice", async () => {
    const { token } = await signUp(ctx);
    const get = await call(ctx, "GET", "/me/notifications", { token });
    expect(get.body).toEqual({
      telegram: { available: true, linked: false, botUsername: "harness_bot" },
      email: { available: true, enabled: false, address: "a@example.com" },
    });
    expect((await call(ctx, "PUT", "/me/notifications", { token, body: { email: true } })).status).toBe(200);
    expect((await call(ctx, "GET", "/me/notifications", { token })).body.email.enabled).toBe(true);
    expect((await call(ctx, "PUT", "/me/notifications", { token, body: { email: "yes" } })).status).toBe(400);
    expect((await call(ctx, "GET", "/me/notifications")).status).toBe(401);
  });

  it("links a chat with a one-time /start code, then unlinks", async () => {
    const { token, userId } = await signUp(ctx);
    const link = await call(ctx, "POST", "/me/telegram/link", { token });
    expect(link.body.url).toBe(`https://t.me/harness_bot?start=${link.body.code}`);

    expect((await tgPost(ctx, start(900, `/start ${link.body.code}`))).status).toBe(200);
    const u = await ctx.db.user.findUniqueOrThrow({ where: { id: userId } });
    expect(u.telegramChatId).toBe("900");
    expect(u.telegramLinkCode).toBeNull();
    expect(ctx.telegram.sent.at(-1)).toMatchObject({ op: "sendMessage", args: ["900", expect.stringContaining("Linked to a@example.com")] });

    // The code is used up: a second /start with it links nothing.
    await tgPost(ctx, start(901, `/start ${link.body.code}`));
    expect((await ctx.db.user.findUniqueOrThrow({ where: { id: userId } })).telegramChatId).toBe("900");

    await call(ctx, "DELETE", "/me/telegram", { token });
    expect((await call(ctx, "GET", "/me/notifications", { token })).body.telegram.linked).toBe(false);
  });

  it("does not link from a group chat or with an expired code", async () => {
    const { userId } = await signUp(ctx);
    const expired = newLinkCode(Date.now() - 60 * 60_000);
    await ctx.db.user.update({ where: { id: userId }, data: { telegramLinkCode: expired } });
    await tgPost(ctx, start(902, `/start ${expired}`));
    await tgPost(ctx, { message: { text: `/start ${expired}`, chat: { id: -5, type: "group" } } });
    expect((await ctx.db.user.findUniqueOrThrow({ where: { id: userId } })).telegramChatId).toBeNull();
  });
});

describe("POST /webhooks/telegram approvals", () => {
  it("refuses a missing or wrong secret", async () => {
    await waitingRun(ctx);
    expect((await tgPost(ctx, press(900, "appr:ap1:y"), null)).status).toBe(401);
    expect((await tgPost(ctx, press(900, "appr:ap1:y"), "nope")).status).toBe(401);
    expect(ctx.control.calls.filter((c) => c.op === "answerApproval")).toHaveLength(0);
  });

  it("Approve in the owner's chat resumes the workflow and records who and how", async () => {
    const { userId } = await waitingRun(ctx);
    expect((await tgPost(ctx, press(900, "appr:ap1:y"))).status).toBe(200);
    expect(ctx.control.calls).toContainEqual({ op: "answerApproval", args: ["wf-r1", "r1", true] });
    const ap = await ctx.db.approval.findUniqueOrThrow({ where: { id: "ap1" } });
    expect([ap.decidedBy, ap.decidedVia]).toEqual([userId, "telegram"]);
    expect(ctx.telegram.sent).toContainEqual({ op: "answerCallback", args: ["cb1", "Approved."] });
    expect(ctx.telegram.sent).toContainEqual({ op: "clearButtons", args: ["900", 55] });
  });

  it("a button pressed in another chat answers nothing", async () => {
    await waitingRun(ctx);
    expect((await tgPost(ctx, press(999, "appr:ap1:y"))).status).toBe(200);
    expect(ctx.control.calls.filter((c) => c.op === "answerApproval")).toHaveLength(0);
    expect(ctx.telegram.sent).toContainEqual({ op: "answerCallback", args: ["cb1", "This chat can't answer that approval."] });
  });

  it("a stale button (run moved on) is refused, and the reply says why", async () => {
    await waitingRun(ctx);
    ctx.control.state.pending = null;
    await tgPost(ctx, press(900, "appr:ap1:n"));
    expect(ctx.control.calls.filter((c) => c.op === "answerApproval")).toHaveLength(0);
    expect(ctx.telegram.sent[0]).toMatchObject({ op: "answerCallback", args: ["cb1", expect.stringContaining("not waiting on this approval")] });
  });

  it("the dashboard answer is recorded as web", async () => {
    const { token } = await waitingRun(ctx);
    expect((await call(ctx, "POST", "/runs/r1/approvals/ap1", { token, body: { approved: false } })).status).toBe(202);
    expect((await ctx.db.approval.findUniqueOrThrow({ where: { id: "ap1" } })).decidedVia).toBe("web");
  });
});

describe("parseTelegramUpdate", () => {
  it("reads /start and approval buttons, ignores everything else", () => {
    expect(parseTelegramUpdate(start(1, "/start abc_1"))).toEqual({ type: "start", chatId: "1", code: "abc_1" });
    expect(parseTelegramUpdate(start(1, "/start"))).toEqual({ type: "start", chatId: "1", code: null });
    expect(parseTelegramUpdate(start(1, "hello"))).toBeNull();
    expect(parseTelegramUpdate(press(1, "appr:x1:n"))).toMatchObject({ type: "callback", approvalId: "x1", approved: false, messageId: 55 });
    expect(parseTelegramUpdate(press(1, "appr:x1:maybe"))).toBeNull();
    expect(parseTelegramUpdate(null)).toBeNull();
  });

  it("link codes expire", () => {
    expect(linkCodeExpired(newLinkCode())).toBe(false);
    expect(linkCodeExpired(newLinkCode(Date.now() - 16 * 60_000))).toBe(true);
    expect(linkCodeExpired("garbage")).toBe(true);
  });
});
