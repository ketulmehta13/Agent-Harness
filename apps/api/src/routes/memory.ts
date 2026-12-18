// The user's long-term memory, editable by hand: profile facts, the dated log, and their own skills.
// The same limits as the agent's memory pass apply (shared constants), since every fact goes into
// every run's first message. Each user sees and changes only their own rows.
import { Router } from "express";
import { z } from "zod";
import { builtinSkills, listSkillsFor, Prisma } from "@harness/db";
import {
  EVENT_MAX_CHARS,
  FACT_MAX_CHARS,
  FACTS_CAP_CHARS,
  SKILL_DESCRIPTION_MAX_CHARS,
  SKILL_MAX_CHARS,
  SKILL_NAME,
} from "@harness/shared";
import { matchSkills } from "@harness/shared/skill-learn";
import type { AppDeps } from "../lib/deps.js";
import { conflict, HttpError, notFound } from "../lib/http.js";
import { userId } from "../lib/middleware.js";

const Search = z.object({ q: z.string().trim().max(200).optional() });
const LogList = Search.extend({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).optional(),
});
const Fact = z.object({ text: z.string().trim().min(1).max(FACT_MAX_CHARS) });
const Event = z.object({ text: z.string().trim().min(1).max(EVENT_MAX_CHARS) });
const SkillFields = {
  description: z.string().trim().min(1).max(SKILL_DESCRIPTION_MAX_CHARS),
  body: z.string().trim().min(1).max(SKILL_MAX_CHARS),
};
const NewSkill = z.object({
  name: z.string().trim().regex(SKILL_NAME, "lowercase letters, digits, - and _, starting with a letter or digit (max 60)"),
  ...SkillFields,
});
const SkillPatch = z.object(SkillFields).partial();

const contains = (q: string | undefined) => (q ? { text: { contains: q, mode: "insensitive" as const } } : {});

export function memoryRoutes({ db }: AppDeps): Router {
  const r = Router();

  // --- Facts: short, always in context, so capped in total. ---
  const facts = (uid: string) => db.memoryFact.findMany({ where: { userId: uid }, orderBy: { createdAt: "asc" }, select: { id: true, text: true, runId: true, createdAt: true, updatedAt: true } });
  /** Room check: the new text replaces `replacing` (if given); the total must stay under the cap. */
  const fits = async (uid: string, text: string, replacing?: string) => {
    const used = (await facts(uid)).filter((f) => f.id !== replacing).reduce((n, f) => n + f.text.length, 0);
    if (used + text.length > FACTS_CAP_CHARS) {
      throw new HttpError(400, `facts are limited to ${FACTS_CAP_CHARS} characters in total (${used} used): shorten or delete one first`);
    }
  };
  const ownedFact = async (id: string, uid: string) => {
    const f = await db.memoryFact.findFirst({ where: { id, userId: uid } });
    if (!f) throw notFound("fact");
    return f;
  };

  r.get("/facts", async (req, res) => {
    const { q } = Search.parse(req.query);
    const all = await facts(userId(res));
    const items = q ? all.filter((f) => f.text.toLowerCase().includes(q.toLowerCase())) : all;
    res.json({ items, usedChars: all.reduce((n, f) => n + f.text.length, 0), capChars: FACTS_CAP_CHARS });
  });

  r.post("/facts", async (req, res) => {
    const { text } = Fact.parse(req.body);
    const uid = userId(res);
    await fits(uid, text);
    res.status(201).json(await db.memoryFact.create({ data: { userId: uid, text } }));
  });

  r.patch("/facts/:id", async (req, res) => {
    const { text } = Fact.parse(req.body);
    const uid = userId(res);
    const f = await ownedFact(req.params.id!, uid);
    await fits(uid, text, f.id);
    res.json(await db.memoryFact.update({ where: { id: f.id }, data: { text } }));
  });

  r.delete("/facts/:id", async (req, res) => {
    const f = await ownedFact(req.params.id!, userId(res));
    await db.memoryFact.delete({ where: { id: f.id } });
    res.status(204).end();
  });

  // --- Log: dated events, recalled by relevance; paged, newest first. ---
  const eventView = { id: true, text: true, runId: true, occurredAt: true } as const;
  const ownedEvent = async (id: string, uid: string) => {
    const e = await db.memoryEvent.findFirst({ where: { id, userId: uid }, select: eventView });
    if (!e) throw notFound("log entry");
    return e;
  };

  r.get("/log", async (req, res) => {
    const q = LogList.parse(req.query);
    const rows = await db.memoryEvent.findMany({
      where: { userId: userId(res), ...contains(q.q) },
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: eventView,
    });
    const items = rows.slice(0, q.limit);
    res.json({ items, nextCursor: rows.length > q.limit ? items.at(-1)!.id : null });
  });

  r.post("/log", async (req, res) => {
    const { text } = Event.parse(req.body);
    res.status(201).json(await db.memoryEvent.create({ data: { userId: userId(res), text }, select: eventView }));
  });

  r.patch("/log/:id", async (req, res) => {
    const { text } = Event.parse(req.body);
    const e = await ownedEvent(req.params.id!, userId(res));
    // The search column is generated from text by Postgres, so it follows the edit.
    res.json(await db.memoryEvent.update({ where: { id: e.id }, data: { text }, select: eventView }));
  });

  r.delete("/log/:id", async (req, res) => {
    const e = await ownedEvent(req.params.id!, userId(res));
    await db.memoryEvent.delete({ where: { id: e.id } });
    res.status(204).end();
  });

  // --- Skills: built-in ones are read-only; the user's own can be added, edited and deleted. ---
  r.get("/skills", async (req, res) => {
    const { q } = Search.parse(req.query);
    const all = await listSkillsFor(db, userId(res));
    const needle = q?.toLowerCase();
    res.json({ items: needle ? all.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(needle)) : all });
  });

  // Skills that fit a task about to be started (the new-run form shows them; the worker names them to the agent).
  r.get("/skills/suggest", async (req, res) => {
    const { task } = z.object({ task: z.string().trim().max(20_000).default("") }).parse(req.query);
    res.json({ items: matchSkills(task, await listSkillsFor(db, userId(res))).map(({ name, description }) => ({ name, description })) });
  });

  r.get("/skills/:name", async (req, res) => {
    const name = req.params.name!;
    const own = await db.userSkill.findUnique({ where: { userId_name: { userId: userId(res), name } } });
    if (own) {
      res.json({ name, description: own.description, body: own.body, source: "user" });
      return;
    }
    const builtin = (await builtinSkills()).find((s) => s.name === name);
    if (!builtin) throw notFound("skill");
    res.json(builtin);
  });

  r.post("/skills", async (req, res) => {
    const body = NewSkill.parse(req.body);
    try {
      const s = await db.userSkill.create({ data: { userId: userId(res), ...body } });
      res.status(201).json({ name: s.name, description: s.description, body: s.body, source: "user" });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw conflict("you already have a skill with this name");
      throw err;
    }
  });

  r.patch("/skills/:name", async (req, res) => {
    const patch = SkillPatch.parse(req.body);
    const where = { userId_name: { userId: userId(res), name: req.params.name! } };
    if (!(await db.userSkill.findUnique({ where }))) throw notFound("skill (built-in skills are read-only: add your own with the same name to replace one)");
    const s = await db.userSkill.update({
      where,
      data: { ...(patch.description !== undefined ? { description: patch.description } : {}), ...(patch.body !== undefined ? { body: patch.body } : {}) },
    });
    res.json({ name: s.name, description: s.description, body: s.body, source: "user" });
  });

  r.delete("/skills/:name", async (req, res) => {
    const { count } = await db.userSkill.deleteMany({ where: { userId: userId(res), name: req.params.name! } });
    if (!count) throw notFound("skill (built-in skills can't be deleted)");
    res.status(204).end();
  });

  return r;
}
