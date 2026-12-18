// Live view: a WebSocket at /runs/:id/vnc that carries the desktop sandbox's VNC (RFB) bytes to the
// browser's noVNC client. The bytes travel over `docker exec ... socat` (see openVncStream), so the
// sandbox keeps --network none and no port is published on the host.
import type { IncomingMessage, Server } from "node:http";
import type { Duplex, Readable, Writable } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { PrismaClient } from "@harness/db";
import { roleAtLeast } from "@harness/shared/workspace";
import type { TokenSigner } from "./jwt.js";
import { roleForRun } from "./workspace.js";

/** How the proxy reaches a sandbox's VNC server; tests pass a fake. */
export type VncOpener = {
  isDesktop(containerId: string): Promise<boolean>;
  open(containerId: string): { stdin: Writable; stdout: Readable; kill(): void; once(event: "exit", fn: () => void): unknown };
};

const PATH = /^\/runs\/([\w-]{1,100})\/vnc$/;
/** The browser can't set headers on a WebSocket, so the JWT rides in a subprotocol ("auth.<jwt>"), not the URL (URLs get logged). */
const AUTH_PREFIX = "auth.";
/** Statuses in which the run's sandbox is up (IDLE: it may be paused; then the opener refuses). */
const LIVE = new Set(["RUNNING", "WAITING_APPROVAL", "IDLE", "TAKEN_OVER"]);

type Deps = { db: PrismaClient; tokens: TokenSigner; webOrigin: string; opener: VncOpener };

export function attachVncProxy(server: Server, deps: Deps): WebSocketServer {
  const wss = new WebSocketServer({
    noServer: true,
    // noVNC asks for "binary"; never echo the auth subprotocol back.
    handleProtocols: (protocols) => (protocols.has("binary") ? "binary" : false),
    maxPayload: 1 << 20,
  });
  server.on("upgrade", (req, socket, head) => {
    const match = PATH.exec(new URL(req.url ?? "/", "http://x").pathname);
    if (!match) return refuse(socket, 404, "not found");
    authorize(req, match[1]!, deps).then(
      (r) => ("error" in r ? refuse(socket, r.status, r.error) : wss.handleUpgrade(req, socket, head, (ws) => pipe(ws, deps.opener, r.containerId))),
      () => refuse(socket, 500, "internal error"),
    );
  });
  return wss;
}

async function authorize(req: IncomingMessage, runId: string, deps: Deps): Promise<{ containerId: string } | { status: number; error: string }> {
  // A page on another site can open a WebSocket with the user's cookies; we use no cookies, but check anyway.
  if (req.headers.origin !== deps.webOrigin) return { status: 403, error: "origin not allowed" };
  const token = String(req.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((p) => p.trim())
    .find((p) => p.startsWith(AUTH_PREFIX))
    ?.slice(AUTH_PREFIX.length);
  const userId = token ? await deps.tokens.verify(token) : null;
  if (!userId) return { status: 401, error: "missing or invalid token" };
  const run = await deps.db.run.findUnique({ where: { id: runId }, select: { id: true, desktop: true, status: true, userId: true, workspaceId: true } });
  const role = run ? await roleForRun(deps.db, userId, run) : null;
  if (!run || !role) return { status: 404, error: "run not found" };
  // The socket carries mouse and keyboard too, so it needs member (viewers are read-only).
  if (!roleAtLeast(role, "member")) return { status: 403, error: "the live desktop needs the member role" };
  if (!run.desktop) return { status: 409, error: "this run has no desktop" };
  if (!LIVE.has(run.status)) return { status: 409, error: `run is ${run.status.toLowerCase()}` };
  // Local Docker names the sandbox after the run; the label check makes sure it really is a desktop.
  const containerId = `harness-${run.id}`;
  if (!(await deps.opener.isDesktop(containerId))) return { status: 409, error: "the desktop isn't running (paused or already removed)" };
  return { containerId };
}

function pipe(ws: WebSocket, opener: VncOpener, containerId: string) {
  const vnc = opener.open(containerId);
  vnc.stdout.on("data", (chunk: Buffer) => ws.readyState === ws.OPEN && ws.send(chunk));
  ws.on("message", (data: Buffer) => vnc.stdin.write(data));
  ws.on("close", () => vnc.kill());
  ws.on("error", () => vnc.kill());
  vnc.once("exit", () => ws.close(1011, "desktop connection ended"));
}

function refuse(socket: Duplex, status: number, message: string) {
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
