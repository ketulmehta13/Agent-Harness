// notify() against a real Postgres (harness_worker_test), with fake channels: who gets told, and only once.
import { afterAll, describe, expect, it, vi } from "vitest";

import type { Notifier } from "../notify/notifier.js";

await vi.hoisted(async () => {
  const { WORKER_TEST_DATABASE_URL } = await import("../../test/db-url.js");
  process.env.DATABASE_URL = WORKER_TEST_DATABASE_URL;
  process.env.LLM_PROVIDER = "groq";
  process.env.GROQ_API_KEY ||= "test-key-unused";
  delete (globalThis as { prisma?: unknown }).prisma;
});

const { prisma } = await import("@harness/db");
const { notify, renderNotification } = await import("./notify.js");
const { startRun } = await import("./run.js");


const tag = `ntf-${Date.now().toString(36)}`;

function fake(channel: "telegram" | "email", fail = false) {
  const sent: { to: string; text: string; approvalId?: string }[] = [];
  const n: Notifier = {
    channel,
    async send(to, m) {
      if (fail) throw new Error("provider down");
      sent.push({ to, text: m.text, ...(m.approvalId ? { approvalId: m.approvalId } : {}) });
    },
  };
  return { n, sent };
}

async function runFor(name: string, user: { telegramChatId?: string; notifyEmail?: boolean }) {
  const u = await prisma.user.create({ data: { email: `${tag}-${name}@example.com`, passwordHash: "x", ...user } });
  const runId = `${tag}-${name}`;
  await startRun({ runId, workflowId: "wf", req: { source: "api", userId: u.id, task: "Fix the login bug", idempotencyKey: runId } });
  return { u, runId };
}

afterAll(async () => {
  await prisma.notification.deleteMany({ where: { runId: { startsWith: tag } } });
  await prisma.run.deleteMany({ where: { idempotencyKey: { startsWith: tag } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: tag } } });
  await prisma.$disconnect();
});

describe("notify", () => {
  it("tells each channel the user turned on, once, even when the activity is retried", async () => {
    const { u, runId } = await runFor("both", { telegramChatId: "777", notifyEmail: true });
    const tg = fake("telegram");
    const mail = fake("email");
    const env = { WEB_ORIGIN: "https://harness.example/" };
    const input = { runId, kind: "approval_needed" as const, approvalId: "ap1", action: "git push" };

    expect(await notify(input, { telegram: tg.n, email: mail.n }, env)).toEqual({ sent: ["telegram", "email"] });
    expect(await notify(input, { telegram: tg.n, email: mail.n }, env)).toEqual({ sent: [] }); // retry
    expect(tg.sent).toHaveLength(1);
    expect(tg.sent[0]).toMatchObject({ to: "777", approvalId: "ap1" });
    expect(tg.sent[0]!.text).toContain(`https://harness.example/runs/${runId}`);
    expect(mail.sent[0]!.to).toBe(u.email);
    expect(await prisma.notification.count({ where: { runId } })).toBe(2);
  });

  it("skips channels the user didn't turn on; a second approval in the same run still goes out", async () => {
    const { runId } = await runFor("tg-only", { telegramChatId: "778" });
    const tg = fake("telegram");
    const mail = fake("email");
    await notify({ runId, kind: "approval_needed", approvalId: "a" }, { telegram: tg.n, email: mail.n });
    await notify({ runId, kind: "approval_needed", approvalId: "b" }, { telegram: tg.n, email: mail.n });
    expect(tg.sent.map((s) => s.approvalId)).toEqual(["a", "b"]);
    expect(mail.sent).toHaveLength(0);
  });

  it("never throws: a failed send is not marked sent, so a later retry can still deliver", async () => {
    const { runId } = await runFor("fail", { telegramChatId: "779" });
    expect(await notify({ runId, kind: "run_failed", error: "boom" }, { telegram: fake("telegram", true).n })).toEqual({ sent: [] });
    const ok = fake("telegram");
    expect(await notify({ runId, kind: "run_failed", error: "boom" }, { telegram: ok.n })).toEqual({ sent: ["telegram"] });
  });

  it("does nothing for an unknown run or when no channel is configured", async () => {
    expect(await notify({ runId: `${tag}-missing`, kind: "run_finished" }, { telegram: fake("telegram").n })).toEqual({ sent: [] });
    const { runId } = await runFor("none", { telegramChatId: "780", notifyEmail: true });
    expect(await notify({ runId, kind: "run_finished" }, {})).toEqual({ sent: [] });
  });
});

describe("renderNotification", () => {
  it("keeps long answers short and adds no link without WEB_ORIGIN", () => {
    const n = renderNotification({ runId: "r", kind: "run_finished", finalText: "a".repeat(5_000) }, "task\n\nwith   spaces");
    expect(n.text).toContain("Task: task with spaces");
    expect(n.text.length).toBeLessThan(1_700);
    expect(n.text).not.toContain("/runs/");
    const b = renderNotification({ runId: "r", kind: "budget_exceeded", error: "Daily budget reached" }, "t");
    expect(b.subject).toBe("Daily budget reached: run not started");
  });
});
