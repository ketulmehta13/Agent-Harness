// Voice front end (feature 24): the /voice page and an outside voice assistant (the owner's "Jarvis") start runs,
// hear what's waiting and answer approvals by voice. Every answer carries `speech`, a short sentence to read out.
//
// Auth: the dashboard's JWT, or a voice key ("hv_..."), which works on these routes only, as its user in the
// workspace it was made for, with that user's current role there (removing them from it disables the key).
// Keys are managed with a JWT only: a leaked key can't mint more keys or reach the rest of the API.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { budgetMessage, budgetStatus, roleIn, type PrismaClient } from "@harness/db";
import { runWorkflowId, type RunRequest } from "@harness/shared";
import { roleAtLeast } from "@harness/shared/workspace";
import { Router, type RequestHandler, type Response } from "express";
import { z } from "zod";
import type { AppDeps } from "../lib/deps.js";
import { audit } from "../lib/audit.js";
import { HttpError, notFound } from "../lib/http.js";
import { requireAuth, userId } from "../lib/middleware.js";
import { parseVoiceCommand, speakable } from "../lib/voice-intent.js";
import { need, role, runAccess, workspaceContext, workspaceId } from "../lib/workspace.js";
import { answerApproval } from "../services/approvals.js";

export const VOICE_KEY_PREFIX = "hv_";
const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

const Key = z.string().trim().min(1).max(200).regex(/^[\w.:-]+$/, "letters, digits and . _ : - only");
const Command = z.object({ text: z.string().trim().min(1).max(2_000), idempotencyKey: Key.optional() });
const StartVoiceRun = z.object({ task: z.string().trim().min(1).max(20_000), idempotencyKey: Key.optional() });
const Decision = z.object({ approved: z.boolean() });
const NewKey = z.object({ name: z.string().trim().min(1).max(60) });

/** A voice key, or else the usual JWT + workspace checks. */
export function voiceAuth(deps: Pick<AppDeps, "db" | "tokens">): RequestHandler[] {
  const byKey: RequestHandler = async (req, res, next) => {
    const h = req.headers.authorization;
    if (!h?.startsWith(`Bearer ${VOICE_KEY_PREFIX}`)) return next();
    const key = await deps.db.voiceKey.findUnique({ where: { hash: hashKey(h.slice(7)) } });
    if (!key) throw new HttpError(401, "invalid or revoked voice key");
    const r = await roleIn(deps.db, key.userId, key.workspaceId);
    if (!r) throw new HttpError(403, "this voice key's account is no longer in its workspace");
    res.locals.userId = key.userId;
    res.locals.workspaceId = key.workspaceId;
    res.locals.role = r;
    res.locals.voiceKeyId = key.id;
    // At most once a minute, and never in the request's way.
    if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
      void deps.db.voiceKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
    }
    next();
  };
  const unlessKey = (mw: RequestHandler): RequestHandler => (req, res, next) => (res.locals.voiceKeyId ? next() : mw(req, res, next));
  return [byKey, unlessKey(requireAuth(deps.tokens)), unlessKey(workspaceContext(deps.db))];
}

const short = (s: string, max = 80) => speakable(s, max);
/** A spoken refusal: the HTTP status for programs, `error` (= speech) for the dashboard's error handling. */
const refuse = (res: Response, status: number, body: Record<string, unknown> & { speech: string }) => void res.status(status).json({ ...body, error: body.speech });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Approvals waiting in the active workspace, oldest first, numbered for "approve 2". */
async function pendingIn(db: PrismaClient, ws: string) {
  const rows = await db.approval.findMany({
    where: { status: "PENDING", run: { workspaceId: ws } },
    orderBy: { createdAt: "asc" },
    take: 9,
    select: { id: true, tool: true, createdAt: true, run: { select: { id: true, task: true } } },
  });
  return rows.map((a, i) => ({ n: i + 1, approvalId: a.id, runId: a.run.id, tool: a.tool, task: short(a.run.task), requestedAt: a.createdAt }));
}
type Pending = Awaited<ReturnType<typeof pendingIn>>[number];
const describe = (p: Pending) => `${p.n}: ${p.tool.replaceAll("_", " ")} for "${p.task}"`;

export function voiceRoutes(deps: AppDeps): Router {
  const { db, control } = deps;
  const r = Router();

  const start = async (uid: string, ws: string, task: string, idem?: string) => {
    const key = `${uid}:voice:${idem ?? randomUUID()}`;
    const existing = await db.run.findUnique({ where: { idempotencyKey: key } });
    if (existing) return { status: 200, runId: existing.id, duplicate: true };
    const budget = await budgetStatus(db, uid);
    if (budget.exceeded) throw new HttpError(402, budgetMessage(budget));
    const req: RunRequest = { source: "api", userId: uid, workspaceId: ws, task, idempotencyKey: key };
    const { runId } = await control.start(req, { workflowId: runWorkflowId(key), thread: false });
    return { status: 202, runId, duplicate: false };
  };

  const decide = async (uid: string, approvalId: string, runId: string, approved: boolean) => {
    const { run } = await runAccess(db, uid, runId, "approver");
    await answerApproval({ db, control }, run, approvalId, approved, { userId: uid, via: "voice" });
  };

  r.post("/command", async (req, res) => {
    const { text, idempotencyKey } = Command.parse(req.body);
    const uid = userId(res);
    const ws = workspaceId(res);
    const intent = parseVoiceCommand(text);

    if (intent.kind === "empty") {
      res.json({ intent: intent.kind, speech: "I didn't catch a task. Say what the agent should do." });
      return;
    }
    if (intent.kind === "start") {
      need(res, "member");
      const s = await start(uid, ws, intent.task, idempotencyKey);
      res.status(s.status).json({ intent: intent.kind, runId: s.runId, duplicate: s.duplicate, speech: `Okay, starting: ${short(intent.task)}. I'll let you know if it needs your approval.` });
      return;
    }
    if (!roleAtLeast(role(res), "approver")) {
      const speech = intent.kind === "status" ? "You can't answer approvals in this workspace, so I can't list them." : "You need the approver role in this workspace to answer approvals.";
      if (intent.kind === "status") res.json({ intent: intent.kind, speech, pending: [] });
      else refuse(res, 403, { intent: intent.kind, speech, pending: [] });
      return;
    }
    const pending = await pendingIn(db, ws);
    if (intent.kind === "status") {
      const running = await db.run.count({ where: { workspaceId: ws, status: { in: ["QUEUED", "RUNNING"] } } });
      const lines = [`${plural(running, "run")} in progress.`];
      lines.push(pending.length ? `${plural(pending.length, "approval")} waiting. ${pending.map(describe).join(". ")}.` : "Nothing is waiting for approval.");
      res.json({ intent: intent.kind, running, pending, speech: lines.join(" ") });
      return;
    }
    // approve / deny
    if (!pending.length) {
      refuse(res, 404, { intent: intent.kind, pending, speech: "Nothing is waiting for approval." });
      return;
    }
    const verb = intent.kind === "approve" ? "approve" : "deny";
    if (intent.n === undefined && pending.length > 1) {
      // Several waiting: never guess which one a "yes" was for.
      refuse(res, 409, { intent: intent.kind, needsChoice: true, pending, speech: `${plural(pending.length, "approval")} waiting. ${pending.map(describe).join(". ")}. Say ${verb} and a number.` });
      return;
    }
    const target = intent.n === undefined ? pending[0]! : pending.find((p) => p.n === intent.n);
    if (!target) {
      refuse(res, 404, { intent: intent.kind, pending, speech: `There is no approval number ${intent.n}. ${plural(pending.length, "approval")} waiting.` });
      return;
    }
    await decide(uid, target.approvalId, target.runId, intent.kind === "approve");
    res.status(202).json({
      intent: intent.kind,
      approvalId: target.approvalId,
      runId: target.runId,
      speech: `${intent.kind === "approve" ? "Approved" : "Denied"}: ${target.tool.replaceAll("_", " ")} for "${target.task}".`,
    });
  });

  r.get("/pending", async (_req, res) => {
    if (!roleAtLeast(role(res), "approver")) {
      res.json({ items: [], canApprove: false, speech: "You can't answer approvals in this workspace." });
      return;
    }
    const items = await pendingIn(db, workspaceId(res));
    res.json({ items, canApprove: true, speech: items.length ? `${plural(items.length, "approval")} waiting. ${items.map(describe).join(". ")}.` : "Nothing is waiting for approval." });
  });

  r.post("/runs", async (req, res) => {
    const { task, idempotencyKey } = StartVoiceRun.parse(req.body);
    need(res, "member");
    const s = await start(userId(res), workspaceId(res), task, idempotencyKey);
    res.status(s.status).json({ runId: s.runId, duplicate: s.duplicate, speech: `Okay, starting: ${short(task)}.` });
  });

  r.get("/runs/:id", async (req, res) => {
    const { run } = await runAccess(db, userId(res), req.params.id!, "viewer");
    const speech =
      run.status === "COMPLETED" ? `Done. ${run.finalText ? speakable(run.finalText) : ""}`.trim()
      : run.status === "FAILED" ? `It failed. ${run.error ? speakable(run.error, 160) : ""}`.trim()
      : run.status === "WAITING_APPROVAL" ? "It's waiting for your approval."
      : run.status === "CANCELLED" ? "It was stopped."
      : run.status === "IDLE" ? `It answered and is waiting for you. ${run.finalText ? speakable(run.finalText) : ""}`.trim()
      : "It's still working.";
    res.json({ runId: run.id, status: run.status, speech });
  });

  r.post("/approvals/:approvalId", async (req, res) => {
    const { approved } = Decision.parse(req.body);
    const approval = await db.approval.findUnique({ where: { id: req.params.approvalId! }, select: { id: true, runId: true, tool: true } });
    if (!approval) throw notFound("approval");
    await decide(userId(res), approval.id, approval.runId, approved);
    res.status(202).json({ ok: true, speech: `${approved ? "Approved" : "Denied"}: ${approval.tool.replaceAll("_", " ")}.` });
  });

  // ---- keys (JWT only) ----
  const jwtOnly: RequestHandler = (_req, res, next) => {
    if (res.locals.voiceKeyId) throw new HttpError(403, "voice keys can't manage voice keys: sign in to the dashboard");
    next();
  };

  r.get("/keys", jwtOnly, async (_req, res) => {
    const rows = await db.voiceKey.findMany({
      where: { userId: userId(res), workspaceId: workspaceId(res) },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, prefix: true, lastUsedAt: true, createdAt: true },
    });
    res.json({ items: rows });
  });

  r.post("/keys", jwtOnly, async (req, res) => {
    const { name } = NewKey.parse(req.body);
    // A key that can't start runs would be useless; approvals are checked per call.
    need(res, "member");
    const uid = userId(res);
    if ((await db.voiceKey.count({ where: { userId: uid } })) >= 10) throw new HttpError(409, "you already have 10 voice keys: revoke one first");
    const key = `${VOICE_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
    const row = await db.voiceKey.create({
      data: { userId: uid, workspaceId: workspaceId(res), name, hash: hashKey(key), prefix: key.slice(0, 7) },
      select: { id: true, name: true, prefix: true, lastUsedAt: true, createdAt: true },
    });
    await audit(db, res, { action: "voice_key.create", targetType: "voice_key", targetId: row.id, meta: { name } });
    // The only time the key is ever returned.
    res.status(201).json({ ...row, key });
  });

  r.delete("/keys/:id", jwtOnly, async (req, res) => {
    const row = await db.voiceKey.findFirst({ where: { id: req.params.id!, userId: userId(res) } });
    if (!row) throw notFound("voice key");
    await db.voiceKey.delete({ where: { id: row.id } });
    await audit(db, res, { action: "voice_key.revoke", workspaceId: row.workspaceId, targetType: "voice_key", targetId: row.id, meta: { name: row.name } });
    res.status(204).end();
  });

  return r;
}
