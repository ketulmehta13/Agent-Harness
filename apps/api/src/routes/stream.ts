import type { RequestHandler } from "express";
import { runChannel, type RunStatus } from "@harness/shared";
import type { AppDeps } from "../lib/deps.js";
import { notFound } from "../lib/http.js";
import { userId } from "../lib/middleware.js";
import { failIfLost } from "../services/reconcile.js";

const TERMINAL: RunStatus[] = ["COMPLETED", "FAILED", "CANCELLED"];
const PING_MS = 15_000;

const isTerminalEvent = (data: string) => {
  try {
    const e = JSON.parse(data) as { type?: string; status?: RunStatus };
    return e.type === "status" && e.status !== undefined && TERMINAL.includes(e.status);
  } catch {
    return false;
  }
};

/**
 * GET /runs/:id/stream: Server-Sent Events, one RunEvent JSON per `data:` message, straight from
 * Redis pub/sub. Starts with the run's current status; ends when the run reaches a final status.
 * Live only: earlier events are in GET /runs/:id (steps, approvals).
 */
export function streamRun({ db, events, control }: AppDeps): RequestHandler {
  return async (req, res) => {
    const run = await db.run.findFirst({ where: { id: String(req.params.id), userId: userId(res) } });
    if (!run) throw notFound("run");
    // A lost workflow will never publish again: mark it so the status read below ends the stream.
    await failIfLost(db, control, run);

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Tells nginx-style proxies not to buffer, so events arrive as they happen.
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 3000\n\n");
    const send = (data: string) => res.write(`data: ${data}\n\n`);

    // Set after the subscription and status read below; end() may run before either exists.
    const live: { closed: boolean; ping?: NodeJS.Timeout; unsubscribe?: () => Promise<void> } = { closed: false };
    const end = async () => {
      if (live.closed) return;
      live.closed = true;
      clearInterval(live.ping);
      await live.unsubscribe?.().catch(() => {});
      res.end();
    };
    res.on("close", () => void end());

    // Subscribe before reading the status: anything published in between is still delivered.
    const unsubscribe = await events.subscribe(runChannel(run.workflowId), (data) => {
      if (live.closed) return;
      send(data); // already RunEvent JSON from the worker; JSON has no raw newlines, so one line
      if (isTerminalEvent(data)) void end();
    });
    if (live.closed) return void (await unsubscribe());
    live.unsubscribe = unsubscribe;

    const current = await db.run.findUnique({ where: { id: run.id }, select: { status: true } });
    const status = current?.status ?? run.status;
    send(JSON.stringify({ type: "status", status }));
    if (TERMINAL.includes(status)) return void (await end());
    // Comment lines keep idle connections from being closed by proxies and browsers.
    live.ping = setInterval(() => res.write(": ping\n\n"), PING_MS);
  };
}
