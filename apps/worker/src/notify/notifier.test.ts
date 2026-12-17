import { describe, expect, it, vi } from "vitest";
import { EmailNotifier, TelegramNotifier, notifiersFromEnv, type Notification } from "./notifier.js";

const msg: Notification = { kind: "run_finished", runId: "r1", text: "Run finished", subject: "Run finished: t" };

function fakeFetch(status = 200) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response("{}", { status }));
}

describe("TelegramNotifier", () => {
  it("sends plain text to the chat, with no buttons when nothing needs approving", async () => {
    const f = fakeFetch();
    await new TelegramNotifier("123:abc", f as unknown as typeof fetch).send("42", msg);
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe("https://api.telegram.org/bot123:abc/sendMessage");
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ chat_id: "42", text: "Run finished" });
    expect(body.parse_mode).toBeUndefined();
    expect(body.reply_markup).toBeUndefined();
  });

  it("adds Approve and Reject buttons for an approval", async () => {
    const f = fakeFetch();
    await new TelegramNotifier("t", f as unknown as typeof fetch).send("42", { ...msg, kind: "approval_needed", approvalId: "ap1" });
    const body = JSON.parse(String(f.mock.calls[0]![1]!.body));
    expect(body.reply_markup.inline_keyboard[0]).toEqual([
      { text: "Approve", callback_data: "appr:ap1:y" },
      { text: "Reject", callback_data: "appr:ap1:n" },
    ]);
  });

  it("throws on a refused send without putting the token in the error", async () => {
    const f = fakeFetch(401);
    const err = await new TelegramNotifier("secret-token", f as unknown as typeof fetch).send("42", msg).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("401");
    expect((err as Error).message).not.toContain("secret-token");
  });

  it("caps the text below Telegram's 4096 limit", async () => {
    const f = fakeFetch();
    await new TelegramNotifier("t", f as unknown as typeof fetch).send("42", { ...msg, text: "x".repeat(10_000) });
    expect(JSON.parse(String(f.mock.calls[0]![1]!.body)).text.length).toBe(4_000);
  });
});

describe("EmailNotifier", () => {
  it("sends subject and plain text from the configured address", async () => {
    const sendMail = vi.fn(async () => ({}));
    await new EmailNotifier({ sendMail }, "Harness <h@x.dev>").send("me@x.dev", msg);
    expect(sendMail).toHaveBeenCalledWith({ from: "Harness <h@x.dev>", to: "me@x.dev", subject: "Run finished: t", text: "Run finished" });
  });
});

describe("notifiersFromEnv", () => {
  it("turns on only the channels that are configured", () => {
    expect(notifiersFromEnv({})).toEqual({});
    const both = notifiersFromEnv({ TELEGRAM_BOT_TOKEN: "t", SMTP_URL: "smtp://localhost:2525" });
    expect(both.telegram?.channel).toBe("telegram");
    expect(both.email?.channel).toBe("email");
  });
});
