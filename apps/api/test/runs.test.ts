import { describe, expect, it } from "vitest";
import type { RunRequest } from "@harness/shared";
import { LOST_ERROR } from "../src/services/reconcile.js";
import { call, insertRun, setupApi, signUp, type Ctx } from "./helpers.js";

const ctx = setupApi();
const startCalls = (c: Ctx) => c.control.calls.filter((x) => x.op === "start").map((x) => x.args as [RunRequest, { workflowId: string; thread: boolean }]);

describe("POST /runs", () => {
  it("starts a one-off run: user-scoped key, workflowId from it, 202 with Temporal's run id", async () => {
    const { token, userId } = await signUp(ctx);
    const r = await call(ctx, "POST", "/runs", { token, body: { task: "count to 3", idempotencyKey: "k1" } });
    expect(r).toMatchObject({ status: 202, body: { runId: "temporal-run-1", workflowId: `run-${userId}:k1` } });
    const [req, opts] = startCalls(ctx)[0]!;
    expect(req).toEqual({ source: "api", userId, workspaceId: `ws_${userId}`, task: "count to 3", idempotencyKey: `${userId}:k1` });
    expect(opts).toEqual({ workflowId: `run-${userId}:k1`, thread: false });
  });

  it("a threadId makes it a chat thread (workflowId = the thread), and passes agent and context through", async () => {
    const { token, userId } = await signUp(ctx);
    const agent = await call(ctx, "POST", "/agents", { token, body: { name: "a" } });
    const r = await call(ctx, "POST", "/runs", { token, body: { task: "hi", threadId: "t1", agentId: agent.body.id, context: { x: 1 } } });
    expect(r.body.workflowId).toBe(`thread-${userId}:t1`);
    const [req, opts] = startCalls(ctx)[0]!;
    expect(req).toMatchObject({ source: "chat", threadId: "t1", agentId: agent.body.id, context: { x: 1 } });
    expect(req.idempotencyKey).toMatch(new RegExp(`^${userId}:[0-9a-f-]{36}$`)); // generated
    expect(opts.thread).toBe(true);
  });

  it("the same idempotency key again returns the existing run without starting anything", async () => {
    const { token, userId } = await signUp(ctx);
    await ctx.db.run.create({
      data: { id: "r-old", workflowId: `run-${userId}:k1`, userId, source: "api", task: "t", idempotencyKey: `${userId}:k1` },
    });
    const r = await call(ctx, "POST", "/runs", { token, body: { task: "t", idempotencyKey: "k1" } });
    expect(r).toMatchObject({ status: 200, body: { runId: "r-old", duplicate: true } });
    expect(startCalls(ctx)).toHaveLength(0);
  });

  it("rejects someone else's agent (404) and bad input (400)", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    const agent = await call(ctx, "POST", "/agents", { token: a.token, body: { name: "a" } });
    expect((await call(ctx, "POST", "/runs", { token: b.token, body: { task: "t", agentId: agent.body.id } })).status).toBe(404);
    expect((await call(ctx, "POST", "/runs", { token: b.token, body: { task: "", threadId: "has space" } })).status).toBe(400);
    expect(startCalls(ctx)).toHaveLength(0);
  });
});

describe("GET /runs", () => {
  it("lists only my runs, newest first, with cursor paging and filters", async () => {
    const { token, userId } = await signUp(ctx, "a@example.com");
    const other = await signUp(ctx, "b@example.com");
    const agent = await call(ctx, "POST", "/agents", { token, body: { name: "a" } });
    const t0 = Date.now();
    for (let i = 0; i < 5; i++) {
      await insertRun(ctx, userId, {
        id: `r${i}`,
        createdAt: new Date(t0 + i * 1000),
        status: i % 2 ? "COMPLETED" : "RUNNING",
        ...(i === 4 ? { agentId: agent.body.id } : {}),
      });
    }
    await insertRun(ctx, other.userId, { id: "theirs" });

    const p1 = await call(ctx, "GET", "/runs?limit=2", { token });
    expect(p1.body.items.map((r: { id: string }) => r.id)).toEqual(["r4", "r3"]);
    const p2 = await call(ctx, "GET", `/runs?limit=2&cursor=${p1.body.nextCursor}`, { token });
    expect(p2.body.items.map((r: { id: string }) => r.id)).toEqual(["r2", "r1"]);
    const p3 = await call(ctx, "GET", `/runs?limit=2&cursor=${p2.body.nextCursor}`, { token });
    expect(p3.body).toMatchObject({ items: [{ id: "r0" }], nextCursor: null });

    const done = await call(ctx, "GET", "/runs?status=COMPLETED", { token });
    expect(done.body.items.map((r: { id: string }) => r.id)).toEqual(["r3", "r1"]);
    const byAgent = await call(ctx, "GET", `/runs?agentId=${agent.body.id}`, { token });
    expect(byAgent.body.items.map((r: { id: string }) => r.id)).toEqual(["r4"]);
    expect((await call(ctx, "GET", "/runs?status=BOGUS", { token })).status).toBe(400);
  });
  it("counts agent model steps only as stepCount (no tool or housekeeping rows)", async () => {
    const { token, userId } = await signUp(ctx);
    await insertRun(ctx, userId, { id: "r-steps" });
    await ctx.db.step.createMany({
      data: [
        { runId: "r-steps", index: 0, kind: "llm" },
        { runId: "r-steps", index: 1, kind: "tool", name: "bash" },
        { runId: "r-steps", index: 2, kind: "llm" },
        { runId: "r-steps", index: 3, kind: "llm", name: "memory_pass:2" },
        { runId: "r-steps", index: 4, kind: "llm", name: "compaction:1" },
      ],
    });
    const r = await call(ctx, "GET", "/runs", { token });
    expect(r.body.items[0]).toMatchObject({ id: "r-steps", stepCount: 2 });
    expect(r.body.items[0]).not.toHaveProperty("_count");
  });
});

describe("GET /runs/:id", () => {
  it("returns the run with its steps (in order) and approvals; 404 for someone else's", async () => {
    const { token, userId } = await signUp(ctx, "a@example.com");
    const other = await signUp(ctx, "b@example.com");
    await insertRun(ctx, userId, { id: "r1" });
    await ctx.db.step.createMany({
      data: [
        { runId: "r1", index: 1, kind: "tool", name: "bash" },
        { runId: "r1", index: 0, kind: "llm", name: "model" },
      ],
    });
    await ctx.db.approval.create({ data: { id: "ap1", runId: "r1", stepIndex: 1, tool: "git_push" } });

    const r = await call(ctx, "GET", "/runs/r1", { token });
    expect(r.status).toBe(200);
    expect(r.body.steps.map((s: { index: number }) => s.index)).toEqual([0, 1]);
    expect(r.body.approvals).toMatchObject([{ id: "ap1", status: "PENDING" }]);
    expect((await call(ctx, "GET", "/runs/r1", { token: other.token })).status).toBe(404);
  });
});

describe("signals", () => {
  it("POST /runs/:id/messages signals that execution; 409 once it's not running", async () => {
    const { token, userId } = await signUp(ctx);
    await insertRun(ctx, userId, { id: "r1" });
    const ok = await call(ctx, "POST", "/runs/r1/messages", { token, body: { text: "also add tests" } });
    expect(ok.status).toBe(202);
    expect(ctx.control.calls).toContainEqual({ op: "message", args: ["wf-r1", "r1", "also add tests"] });

    ctx.control.state.active = false;
    expect((await call(ctx, "POST", "/runs/r1/messages", { token, body: { text: "late" } })).status).toBe(409);
    expect((await call(ctx, "POST", "/runs/r1/messages", { token, body: {} })).status).toBe(400);
  });

  it("POST /runs/:id/cancel sends stop; 409 when not running; 404 for someone else's", async () => {
    const { token, userId } = await signUp(ctx, "a@example.com");
    const other = await signUp(ctx, "b@example.com");
    await insertRun(ctx, userId, { id: "r1" });
    expect((await call(ctx, "POST", "/runs/r1/cancel", { token: other.token })).status).toBe(404);
    expect((await call(ctx, "POST", "/runs/r1/cancel", { token })).status).toBe(202);
    expect(ctx.control.calls).toContainEqual({ op: "stop", args: ["wf-r1", "r1"] });
    ctx.control.state.active = false;
    expect((await call(ctx, "POST", "/runs/r1/cancel", { token })).status).toBe(409);
  });

  it("POST /runs/:id/approvals/:approvalId answers only the approval the run is waiting on", async () => {
    const { token, userId } = await signUp(ctx);
    await insertRun(ctx, userId, { id: "r1", status: "WAITING_APPROVAL" });
    await ctx.db.approval.createMany({
      data: [
        { id: "ap1", runId: "r1", stepIndex: 3, tool: "git_push" },
        { id: "ap0", runId: "r1", stepIndex: 1, tool: "git_push", status: "REJECTED" },
      ],
    });
    const decide = (id: string, approved: unknown) => call(ctx, "POST", `/runs/r1/approvals/${id}`, { token, body: { approved } });

    // Run not waiting on ap1 (e.g. a stale page): refuse instead of approving something else.
    ctx.control.state.pending = null;
    expect((await decide("ap1", true)).status).toBe(409);

    ctx.control.state.pending = { approvalId: "ap1", tool: "git_push", input: {}, requestedAtMs: 0, timeoutMs: 1 };
    expect((await decide("ap1", true)).status).toBe(202);
    expect(ctx.control.calls).toContainEqual({ op: "answerApproval", args: ["wf-r1", "r1", true] });

    expect((await decide("ap0", true)).status).toBe(409); // already decided
    expect((await decide("missing", true)).status).toBe(404);
    expect((await decide("ap1", "yes")).status).toBe(400);
  });
});

// The workflow writes a run's final status itself; if Temporal loses it (dev server restarted in
// memory, terminated in the UI), the API marks the run FAILED the next time it's read.
describe("runs whose workflow is gone", () => {
  it("are marked FAILED on read, with their pending approvals cancelled", async () => {
    const { token, userId } = await signUp(ctx);
    await insertRun(ctx, userId, { id: "r1", status: "WAITING_APPROVAL" });
    await ctx.db.approval.create({ data: { id: "ap1", runId: "r1", stepIndex: 3, tool: "git_push" } });
    ctx.control.state.active = false;

    const one = await call(ctx, "GET", "/runs/r1", { token });
    expect(one.body).toMatchObject({ status: "FAILED", error: LOST_ERROR, finishedAt: expect.any(String) });
    expect(one.body.approvals[0]).toMatchObject({ id: "ap1", status: "CANCELLED" });
    const list = await call(ctx, "GET", "/runs", { token });
    expect(list.body.items[0]).toMatchObject({ id: "r1", status: "FAILED" });
  });

  it("show up as FAILED in the list too, and a message to them is a 409", async () => {
    const { token, userId } = await signUp(ctx);
    await insertRun(ctx, userId, { id: "r1" });
    await insertRun(ctx, userId, { id: "r2", status: "COMPLETED" });
    ctx.control.state.active = false;

    const list = await call(ctx, "GET", "/runs", { token });
    const byId = Object.fromEntries(list.body.items.map((r: { id: string; status: string }) => [r.id, r.status]));
    expect(byId).toEqual({ r1: "FAILED", r2: "COMPLETED" }); // finished runs are never touched
    const msg = await call(ctx, "POST", "/runs/r1/messages", { token, body: { text: "hello?" } });
    expect(msg.status).toBe(409);
  });

  it("are left alone when Temporal can't be asked (never marks on doubt)", async () => {
    const { token, userId } = await signUp(ctx);
    await insertRun(ctx, userId, { id: "r1" });
    ctx.control.control.isActive = async () => {
      throw new Error("temporal unreachable");
    };
    expect((await call(ctx, "GET", "/runs/r1", { token })).body).toMatchObject({ status: "RUNNING", error: null });
    expect((await call(ctx, "GET", "/runs", { token })).body.items[0]).toMatchObject({ status: "RUNNING" });
  });
});

describe("GET /runs/:id/stream (SSE)", () => {
  /** Reads the stream until it ends (or times out), returning the `data:` payloads. */
  async function readStream(res: Response, onFirst?: () => void, timeoutMs = 5_000) {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let first = true;
    const timer = setTimeout(() => void reader.cancel(), timeoutMs);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (first && text.includes("data:")) {
        first = false;
        onFirst?.();
      }
    }
    clearTimeout(timer);
    return text
      .split("\n\n")
      .filter((b) => b.startsWith("data: "))
      .map((b) => JSON.parse(b.slice(6)));
  }

  it("streams the current status, then live events from Redis, and ends on a final status", async () => {
    const { token, userId } = await signUp(ctx);
    await insertRun(ctx, userId, { id: "r1" });
    const res = await fetch(`${ctx.base}/runs/r1/stream`, { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");

    const events = await readStream(res, () => {
      ctx.events.emit("run:wf-r1", { type: "llm", step: 1, text: "thinking" });
      ctx.events.emit("run:wf-r1", { type: "status", status: "COMPLETED" });
    });
    expect(events).toEqual([
      { type: "status", status: "RUNNING" },
      { type: "llm", step: 1, text: "thinking" },
      { type: "status", status: "COMPLETED" },
    ]);
    // The Redis subscription is released when the stream ends.
    await new Promise((r) => setTimeout(r, 50));
    expect(ctx.events.count("run:wf-r1")).toBe(0);
  });

  it("a finished run gets one status event and the stream closes", async () => {
    const { token, userId } = await signUp(ctx);
    await insertRun(ctx, userId, { id: "r1", status: "COMPLETED" });
    const res = await fetch(`${ctx.base}/runs/r1/stream?access_token=${token}`); // EventSource style
    expect(await readStream(res)).toEqual([{ type: "status", status: "COMPLETED" }]);
  });

  it("a run whose workflow is gone gets FAILED at once instead of waiting forever", async () => {
    const { token, userId } = await signUp(ctx);
    await insertRun(ctx, userId, { id: "r1" });
    ctx.control.state.active = false;
    const res = await fetch(`${ctx.base}/runs/r1/stream?access_token=${token}`);
    expect(await readStream(res)).toEqual([{ type: "status", status: "FAILED" }]);
  });

  it("needs auth and ownership", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    await insertRun(ctx, a.userId, { id: "r1" });
    expect((await fetch(`${ctx.base}/runs/r1/stream`)).status).toBe(401);
    expect((await fetch(`${ctx.base}/runs/r1/stream?access_token=${b.token}`)).status).toBe(404);
  });
});
