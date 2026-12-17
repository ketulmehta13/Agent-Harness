import { describe, expect, it } from "vitest";
import { call, insertRun, setupApi, signUp } from "./helpers.js";

const ctx = setupApi();

/** A send_to_user message, as the worker's tool writes it; `at` orders the inbox. */
const addMessage = (runId: string, index: number, text: string, at: string) =>
  ctx.db.userMessage.create({ data: { runId, index, text, createdAt: new Date(at) } });

describe("GET /messages (inbox)", () => {
  it("lists only my messages, newest first, each with the run it came from", async () => {
    const me = await signUp(ctx, "a@example.com");
    const other = await signUp(ctx, "b@example.com");
    await insertRun(ctx, me.userId, { id: "r1" });
    await insertRun(ctx, me.userId, { id: "r2", status: "COMPLETED" });
    await insertRun(ctx, other.userId, { id: "r3" });
    await addMessage("r1", 2, "older", "2026-12-17T08:00:00Z");
    await addMessage("r2", 4, "newer", "2026-12-17T09:00:00Z");
    await addMessage("r3", 1, "not mine", "2026-12-17T10:00:00Z");

    const res = await call(ctx, "GET", "/messages", { token: me.token });
    expect(res.status).toBe(200);
    expect(res.body.items.map((m: { text: string }) => m.text)).toEqual(["newer", "older"]);
    expect(res.body.items[0]).toMatchObject({ run: { id: "r2", task: "t", source: "api", status: "COMPLETED" } });
    expect(res.body.nextCursor).toBeNull();
  });

  it("pages with a cursor without skipping or repeating", async () => {
    const me = await signUp(ctx);
    await insertRun(ctx, me.userId, { id: "r1" });
    for (let i = 0; i < 5; i++) await addMessage("r1", i, `m${i}`, `2026-12-17T08:0${i}:00Z`);

    const page1 = await call(ctx, "GET", "/messages?limit=2", { token: me.token });
    const page2 = await call(ctx, "GET", `/messages?limit=2&cursor=${page1.body.nextCursor}`, { token: me.token });
    const page3 = await call(ctx, "GET", `/messages?limit=2&cursor=${page2.body.nextCursor}`, { token: me.token });
    const texts = [page1, page2, page3].flatMap((p) => p.body.items.map((m: { text: string }) => m.text));
    expect(texts).toEqual(["m4", "m3", "m2", "m1", "m0"]);
    expect(page3.body.nextCursor).toBeNull();
  });

  it("needs a token and valid paging", async () => {
    const me = await signUp(ctx);
    expect((await call(ctx, "GET", "/messages")).status).toBe(401);
    expect((await call(ctx, "GET", "/messages?limit=0", { token: me.token })).status).toBe(400);
  });
});
