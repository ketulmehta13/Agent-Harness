import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { tokenSigner } from "../src/lib/jwt.js";
import { attachVncProxy, type VncOpener } from "../src/lib/vnc.js";
import { call, insertRun, setupApi, signUp, WEB_ORIGIN } from "./helpers.js";

const ctx = setupApi();

describe("take over / hand back", () => {
  it("signals the run's workflow, for desktop runs only", async () => {
    const a = await signUp(ctx, "a@example.com");
    const run = await insertRun(ctx, a.userId);
    expect(await call(ctx, "POST", `/runs/${run.id}/takeover`, { token: a.token })).toMatchObject({ status: 409, body: { error: expect.stringContaining("no desktop") } });

    await ctx.db.run.update({ where: { id: run.id }, data: { desktop: true } });
    expect((await call(ctx, "POST", `/runs/${run.id}/takeover`, { token: a.token })).status).toBe(202);
    expect((await call(ctx, "POST", `/runs/${run.id}/handback`, { token: a.token })).status).toBe(202);
    expect(ctx.control.calls.map((c) => c.op)).toEqual(expect.arrayContaining(["takeOver", "handBack"]));
    expect(ctx.control.calls.find((c) => c.op === "takeOver")!.args).toEqual([`wf-${run.id}`, run.id]);
  });

  it("refuses other users' runs and finished runs", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    const run = await insertRun(ctx, a.userId);
    await ctx.db.run.update({ where: { id: run.id }, data: { desktop: true } });
    expect((await call(ctx, "POST", `/runs/${run.id}/takeover`, { token: b.token })).status).toBe(404);
    ctx.control.state.active = false;
    expect((await call(ctx, "POST", `/runs/${run.id}/takeover`, { token: a.token })).status).toBe(409);
  });

  it("passes the desktop flag through when a run starts", async () => {
    const { token } = await signUp(ctx);
    await call(ctx, "POST", "/runs", { token, body: { task: "open the browser", desktop: true } });
    expect(ctx.control.calls.find((c) => c.op === "start")!.args[0]).toMatchObject({ desktop: true });
  });
});

describe("live view proxy (/runs/:id/vnc)", () => {
  let server: Server;
  let url: string;
  const opened: string[] = [];
  let desktopUp = true;
  // Echo "VNC server": greets like RFB, then sends back whatever the browser sends.
  const opener: VncOpener = {
    isDesktop: async () => desktopUp,
    open: (id) => {
      opened.push(id);
      const pipe = new PassThrough();
      const proc = Object.assign(new EventEmitter(), { stdin: pipe, stdout: pipe, kill: () => void proc.emit("exit") });
      queueMicrotask(() => pipe.write("RFB 003.008\n"));
      return proc;
    },
  };

  beforeAll(async () => {
    server = createServer();
    attachVncProxy(server, { db: ctx.db, tokens: tokenSigner(ctx.config.jwtSecret), webOrigin: WEB_ORIGIN, opener });
    server.listen(0);
    await new Promise((r) => server.once("listening", r));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => void server.close());

  /** Opens the socket; resolves with the first message, or the HTTP status it was refused with. */
  const connect = (path: string, protocols: string[], origin = WEB_ORIGIN) =>
    new Promise<{ first?: string; status?: number; ws?: WebSocket }>((resolve) => {
      const ws = new WebSocket(url + path, protocols, { origin });
      ws.once("message", (d: Buffer) => resolve({ first: d.toString(), ws }));
      ws.once("unexpected-response", (_req, res) => resolve({ status: res.statusCode ?? 0 }));
      ws.once("error", () => resolve({ status: -1 }));
    });

  it("streams the desktop's bytes both ways for the run's owner", async () => {
    const a = await signUp(ctx, "a@example.com");
    const run = await insertRun(ctx, a.userId);
    await ctx.db.run.update({ where: { id: run.id }, data: { desktop: true } });
    const { first, ws } = await connect(`/runs/${run.id}/vnc`, ["binary", `auth.${a.token}`]);
    expect(first).toBe("RFB 003.008\n");
    expect(ws!.protocol).toBe("binary"); // the token is never echoed back
    expect(opened.at(-1)).toBe(`harness-${run.id}`);
    const echoed = new Promise<string>((r) => ws!.once("message", (d: Buffer) => r(d.toString())));
    ws!.send(Buffer.from("RFB 003.008\n"));
    expect(await echoed).toBe("RFB 003.008\n");
    ws!.close();
  });

  it("refuses: no token, another user, wrong origin, a non-desktop or finished run, a stopped desktop", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    const run = await insertRun(ctx, a.userId);
    const path = `/runs/${run.id}/vnc`;
    const auth = (t: string) => ["binary", `auth.${t}`];

    expect((await connect(path, ["binary"])).status).toBe(401);
    expect((await connect(path, auth("not-a-jwt"))).status).toBe(401);
    expect((await connect(path, auth(a.token), "https://evil.example")).status).toBe(403);
    expect((await connect(path, auth(b.token))).status).toBe(404);
    expect((await connect(path, auth(a.token))).status).toBe(409); // not a desktop run

    await ctx.db.run.update({ where: { id: run.id }, data: { desktop: true } });
    desktopUp = false;
    expect((await connect(path, auth(a.token))).status).toBe(409);
    desktopUp = true;
    await ctx.db.run.update({ where: { id: run.id }, data: { status: "COMPLETED" } });
    expect((await connect(path, auth(a.token))).status).toBe(409);
    expect((await connect(`/runs/${run.id}/other`, auth(a.token))).status).toBe(404);
  });
});
