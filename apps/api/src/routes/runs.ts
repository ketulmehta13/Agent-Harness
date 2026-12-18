import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { budgetMessage, budgetStatus } from "@harness/db";
import { attachedFilesNote, checkTemplateValues, INPUT_LIMITS, renderTemplate, runWorkflowId, type RunRequest } from "@harness/shared";
import type { AppDeps } from "../lib/deps.js";
import { conflict, HttpError, notFound } from "../lib/http.js";
import { userId } from "../lib/middleware.js";
import { need, runAccess, workspaceId } from "../lib/workspace.js";
import type { Role } from "@harness/shared/workspace";
import { answerApproval } from "../services/approvals.js";
import { audit } from "../lib/audit.js";
import { failIfLost, failLostRuns, LOST_ERROR } from "../services/reconcile.js";
import { streamRun } from "./stream.js";
import { loadTemplate } from "./templates.js";
import { draftSkill } from "@harness/shared/skill-learn";

const newRunId = (body: unknown) => (body as { runId?: string } | null)?.runId ?? null;

// Keys and thread ids become part of Temporal workflow ids: keep them short and plain.
const Key = z.string().trim().min(1).max(200).regex(/^[\w.:-]+$/, "letters, digits and . _ : - only");

const StartRun = z.object({
  /** Either a task, or a template plus its form values (the API fills the prompt). */
  task: z.string().trim().min(1).max(20_000).optional(),
  template: z.object({ id: z.string().min(1).max(100), values: z.record(z.string(), z.string().max(20_000)).default({}) }).optional(),
  agentId: z.string().min(1).optional(),
  /** Same thread = same workflow: a message while it runs, a new run after it finished. */
  threadId: Key.optional(),
  /** Retrying with the same key never starts a second run. Default: a fresh UUID. */
  idempotencyKey: Key.optional(),
  context: z.unknown().optional(),
  /** Uploaded input files (ids from POST /files), copied into the run's sandbox. */
  files: z.array(z.string().min(1).max(100)).max(INPUT_LIMITS.maxFiles).optional(),
  /** Run in the desktop sandbox (screen + browser) with a live view on the run page. */
  desktop: z.boolean().optional(),
}).refine((b) => (b.task === undefined) !== (b.template === undefined), { message: "give either task or template", path: ["task"] });

const ListRuns = z.object({
  status: z.enum(["QUEUED", "RUNNING", "WAITING_APPROVAL", "IDLE", "TAKEN_OVER", "COMPLETED", "FAILED", "CANCELLED"]).optional(),
  agentId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).optional(),
});

/** Fork: redo the run from an agent step (1-based), optionally with an edited task. */
const Fork = z.object({
  fromStep: z.number().int().min(1),
  task: z.string().trim().min(1).max(20_000).optional(),
  idempotencyKey: Key.optional(),
});
const Replay = z.object({ idempotencyKey: Key.optional() });

const Message = z.object({ text: z.string().trim().min(1).max(20_000) });
const Decision = z.object({ approved: z.boolean() });

const HOUSEKEEPING = { OR: [{ name: { startsWith: "compaction:" } }, { name: { startsWith: "memory_pass:" } }] };

export function runRoutes(deps: AppDeps): Router {
  const { db, control } = deps;
  const r = Router();

  /** The run, if the caller has at least role `min` in its workspace (see lib/workspace.ts). */
  const owned = async (id: string, uid: string, min: Role) => (await runAccess(db, uid, id, min)).run;
  /** Signals only make sense while that exact execution runs. Changing a run needs member. */
  const active = async (id: string, uid: string) => {
    const run = await owned(id, uid, "member");
    if (!(await control.isActive(run.workflowId, run.id))) {
      const lost = await failIfLost(db, control, run);
      throw conflict(`run is not active (status ${lost ? "FAILED" : run.status})`);
    }
    return run;
  };

  /**
   * Starts a new run from an earlier one: a fork (beforeIndex set: the steps before it are copied) or
   * a replay (start over). Same agent, template and desktop setting; a new idempotency key.
   */
  const startFrom = async (
    uid: string,
    src: { id: string; task: string; agentId: string | null; templateId: string | null; desktop: boolean; workspaceId: string | null },
    opts: { task?: string; beforeIndex?: number; idempotencyKey?: string },
  ) => {
    const key = `${uid}:${opts.idempotencyKey ?? randomUUID()}`;
    const existing = await db.run.findUnique({ where: { idempotencyKey: key } });
    if (existing) return { status: 200, body: { runId: existing.id, workflowId: existing.workflowId, duplicate: true } };
    const budget = await budgetStatus(db, uid);
    if (budget.exceeded) throw new HttpError(402, budgetMessage(budget));
    const runReq: RunRequest = {
      source: "api",
      userId: uid,
      task: opts.task ?? src.task,
      idempotencyKey: key,
      // The new run lives where its source does.
      ...(src.workspaceId ? { workspaceId: src.workspaceId } : {}),
      ...(src.agentId ? { agentId: src.agentId } : {}),
      ...(src.templateId ? { templateId: src.templateId } : {}),
      ...(src.desktop ? { desktop: true } : {}),
      fork: { runId: src.id, ...(opts.beforeIndex !== undefined ? { beforeIndex: opts.beforeIndex } : {}) },
    };
    const workflowId = runWorkflowId(key);
    const { runId } = await control.start(runReq, { workflowId, thread: false });
    return { status: 202, body: { runId, workflowId } };
  };

  r.post("/", async (req, res) => {
    const body = StartRun.parse(req.body);
    const uid = userId(res);
    // Viewers can't start runs (feature 16).
    need(res, "member");
    const ws = workspaceId(res);
    if (body.agentId && !(await db.agent.findFirst({ where: { id: body.agentId, workspaceId: ws } }))) throw notFound("agent");
    let task = body.task ?? "";
    if (body.template) {
      const t = await loadTemplate(db, body.template.id, ws);
      if (!t) throw notFound("template");
      const errors = checkTemplateValues(t.fields, body.template.values);
      if (Object.keys(errors).length) {
        res.status(400).json({ error: "invalid template values", issues: Object.entries(errors).map(([path, message]) => ({ path, message })) });
        return;
      }
      task = renderTemplate(t.prompt, t.fields, body.template.values);
    }

    // Scoped by user, so two users' keys or thread ids can never address the same workflow.
    const key = `${uid}:${body.idempotencyKey ?? randomUUID()}`;
    const existing = await db.run.findUnique({ where: { idempotencyKey: key } });
    if (existing) {
      res.json({ runId: existing.id, workflowId: existing.workflowId, duplicate: true });
      return;
    }
    const fileIds = body.files?.length ? [...new Set(body.files)] : undefined;
    if (fileIds) {
      // A message to a running thread carries text only; files go with a new run.
      if (body.threadId) throw new HttpError(400, "files can only be attached when starting a run, not to a chat thread");
      const rows = await db.artifact.findMany({ where: { id: { in: fileIds }, userId: uid, kind: "input", runId: null } });
      if (rows.length !== fileIds.length) throw new HttpError(400, "some attached files weren't found (or already belong to a run): upload them again");
      if (new Set(rows.map((f) => f.name)).size !== rows.length) throw new HttpError(400, "two attached files have the same name");
      // Names and sizes only: the contents stay in the sandbox, out of the prompt.
      task = `${task}\n\n${attachedFilesNote(rows)}`;
    }
    // Refuse early with the reason (402), instead of a run that fails at once. The worker checks again,
    // since cron and webhook runs never come through here.
    const budget = await budgetStatus(db, uid);
    if (budget.exceeded) throw new HttpError(402, budgetMessage(budget));
    const workflowId = body.threadId ? `thread-${uid}:${body.threadId}` : runWorkflowId(key);
    const runReq: RunRequest = {
      source: body.threadId ? "chat" : "api",
      userId: uid,
      workspaceId: ws,
      task,
      idempotencyKey: key,
      ...(body.template ? { templateId: body.template.id } : {}),
      ...(body.threadId ? { threadId: body.threadId } : {}),
      ...(body.agentId ? { agentId: body.agentId } : {}),
      ...(body.context !== undefined ? { context: body.context } : {}),
      ...(fileIds ? { fileIds } : {}),
      ...(body.desktop ? { desktop: true } : {}),
    };
    const { runId } = await control.start(runReq, { workflowId, thread: body.threadId !== undefined });
    // 202: accepted; the run proceeds in the worker. Follow it on /runs/:id/stream.
    res.status(202).json({ runId, workflowId });
  });

  r.get("/", async (req, res) => {
    const q = ListRuns.parse(req.query);
    const rows = await db.run.findMany({
      where: { workspaceId: workspaceId(res), ...(q.status ? { status: q.status } : {}), ...(q.agentId ? { agentId: q.agentId } : {}) },
      // id breaks createdAt ties, so the cursor order is total and pages never skip or repeat a row.
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      // Agent steps only: llm rows, minus the harness's own housekeeping calls (named
      // "compaction:<n>" / "memory_pass:<n>"), so it matches the run page's step x/max. `name: null` is listed
      // separately: SQL's NOT (NULL LIKE ...) is NULL, which would drop unnamed rows. One COUNT, no N+1.
      include: { _count: { select: { steps: { where: { kind: "llm", OR: [{ name: null }, { NOT: HOUSEKEEPING }] } } } } },
    });
    const page = rows.slice(0, q.limit);
    const lost = await failLostRuns(db, control, page);
    const items = page.map(({ _count, ...run }) => ({
      ...run,
      ...(lost.has(run.id) ? { status: "FAILED" as const, error: LOST_ERROR } : {}),
      stepCount: _count.steps,
    }));
    res.json({ items, nextCursor: rows.length > q.limit ? items.at(-1)!.id : null });
  });

  r.get("/:id", async (req, res) => {
    const { role } = await runAccess(db, userId(res), req.params.id!, "viewer");
    const load = () =>
      db.run.findFirst({
        where: { id: req.params.id! },
        include: { steps: { orderBy: { index: "asc" } }, approvals: { orderBy: { createdAt: "asc" } }, userMessages: { orderBy: { index: "asc" } },
          // For the dashboard header ("step x/max", agent name) in the same request.
          agent: { select: { id: true, name: true, model: true, maxSteps: true } },
          // Where a fork would restore files from (the run page marks these steps).
          checkpoints: { select: { stepIndex: true, createdAt: true }, orderBy: { stepIndex: "asc" } },
        },
      });
    const run = await load();
    if (!run) throw notFound("run");
    // Lost workflow: reload, so the status and the cancelled approvals both show.
    // yourRole: the dashboard hides what the caller can't do (approve, cancel, fork).
    res.json({ ...((await failIfLost(db, control, run)) ? await load() : run), yourRole: role });
  });

  // The run tree (feature 22): helpers this run started (spawn_helper, delegate_parallel), and its own parent.
  // Helpers are one level deep (they can't delegate), so no recursion. Access follows the parent run.
  r.get("/:id/helpers", async (req, res) => {
    const { run } = await runAccess(db, userId(res), req.params.id!, "viewer");
    const rows = await db.run.findMany({
      where: { parentRunId: run.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 50,
      select: { id: true, task: true, status: true, costUsd: true, createdAt: true, finishedAt: true, idempotencyKey: true, _count: { select: { steps: true } } },
    });
    const parent = run.parentRunId ? await db.run.findUnique({ where: { id: run.parentRunId }, select: { id: true, task: true, status: true } }) : null;
    res.json({
      parent,
      items: rows.map(({ _count, idempotencyKey, ...h }) => ({
        ...h,
        steps: _count.steps,
        // delegate_parallel children have keys "...:helper:<step>.<part>": the part groups them on the page.
        group: /:helper:(\d+)\.\d+$/.exec(idempotencyKey)?.[1] ?? null,
      })),
    });
  });

  r.get("/:id/stream", streamRun(deps));

  r.post("/:id/messages", async (req, res) => {
    const { text } = Message.parse(req.body);
    const run = await active(req.params.id!, userId(res));
    await control.message(run.workflowId, run.id, text);
    res.status(202).json({ ok: true });
  });

  r.post("/:id/approvals/:approvalId", async (req, res) => {
    const { approved } = Decision.parse(req.body);
    const uid = userId(res);
    // Only approvers (and owners) answer approvals, in the run's own workspace.
    const run = await owned(req.params.id!, uid, "approver");
    await answerApproval({ db, control }, run, req.params.approvalId!, approved, { userId: uid, via: "web" });
    res.status(202).json({ ok: true });
  });

  // Take over / hand back the live desktop. Desktop runs only: there's nothing to drive otherwise.
  for (const action of ["takeover", "handback"] as const) {
    r.post(`/:id/${action}`, async (req, res) => {
      const run = await active(req.params.id!, userId(res));
      if (!run.desktop) throw conflict("this run has no desktop to take over");
      await (action === "takeover" ? control.takeOver : control.handBack)(run.workflowId, run.id);
      await audit(db, res, { action: `run.${action}`, workspaceId: run.workspaceId, runId: run.id, targetType: "run", targetId: run.id });
      res.status(202).json({ ok: true });
    });
  }

  // Fork from a step: a new run with the steps before it copied, continuing from there.
  // Learning by demonstration: a skill draft (goal, steps, checks) from a run that finished well. The user edits
  // and saves it on the run page (POST /memory/skills); nothing is saved here.
  r.get("/:id/skill-draft", async (req, res) => {
    const { run } = await runAccess(db, userId(res), req.params.id!, "viewer");
    // COMPLETED, or a thread that answered (IDLE with an answer): a failed run is not a recipe to repeat.
    if (!(run.status === "COMPLETED" || (run.status === "IDLE" && run.finalText))) throw conflict("only a run that finished successfully can become a skill");
    const steps = await db.step.findMany({ where: { runId: run.id }, orderBy: { index: "asc" }, select: { kind: true, name: true, input: true, output: true } });
    const draft = draftSkill(run, steps);
    const taken = await db.userSkill.findUnique({ where: { userId_name: { userId: userId(res), name: draft.name } }, select: { id: true } });
    res.json({ ...draft, nameTaken: Boolean(taken) });
  });

  r.post("/:id/fork", async (req, res) => {
    const body = Fork.parse(req.body);
    const uid = userId(res);
    const run = await owned(req.params.id!, uid, "member");
    // A thread's history is a conversation with many turns; forking one isn't supported.
    if (run.threadId) throw new HttpError(400, "chat threads can't be forked; start a new run instead");
    // Step N = the N-th agent model call (what the run page numbers), not counting housekeeping calls.
    const calls = await db.step.findMany({
      where: { runId: run.id, kind: "llm", OR: [{ name: null }, { NOT: HOUSEKEEPING }] },
      orderBy: { index: "asc" },
      select: { index: true },
    });
    const at = calls[body.fromStep - 1];
    if (!at) throw new HttpError(400, `this run has ${calls.length} step(s); pick a step from 1 to ${calls.length}`);
    const out = await startFrom(uid, run, {
      beforeIndex: at.index,
      ...(body.task ? { task: body.task } : {}),
      ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
    });
    await audit(db, res, { action: "run.fork", workspaceId: run.workspaceId, runId: run.id, targetType: "run", targetId: run.id, meta: { fromStep: body.fromStep, newRunId: newRunId(out.body) } });
    res.status(out.status).json(out.body);
  });

  // Replay: run a failed or stopped run again from the start, same task and settings.
  r.post("/:id/replay", async (req, res) => {
    const body = Replay.parse(req.body ?? {});
    const uid = userId(res);
    const run = await owned(req.params.id!, uid, "member");
    if (run.status !== "FAILED" && run.status !== "CANCELLED") throw conflict(`only failed or stopped runs can be replayed (status ${run.status})`);
    if (run.threadId) throw new HttpError(400, "chat threads can't be replayed; send a new message instead");
    const out = await startFrom(uid, run, body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {});
    await audit(db, res, { action: "run.replay", workspaceId: run.workspaceId, runId: run.id, targetType: "run", targetId: run.id, meta: { newRunId: newRunId(out.body) } });
    res.status(out.status).json(out.body);
  });

  r.post("/:id/cancel", async (req, res) => {
    const run = await active(req.params.id!, userId(res));
    await control.stop(run.workflowId, run.id);
    await audit(db, res, { action: "run.cancel", workspaceId: run.workspaceId, runId: run.id, targetType: "run", targetId: run.id });
    res.status(202).json({ ok: true });
  });

  return r;
}
