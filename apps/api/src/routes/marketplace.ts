// Marketplace (feature 20): publish an agent or template for every account, browse and search, copy one into
// your workspace, rate it. What gets published is a snapshot built from an allow-list of config fields, checked
// for anything that looks like a credential and for the values of the workspace's own secrets.
import { loadSecrets, masterKey, secretNames, type Prisma, type PrismaClient } from "@harness/db";
import {
  AgentSnapshotSchema,
  compareVersions,
  credentialLike,
  LISTING_KINDS,
  LISTING_VERSION,
  TemplateAgentSchema,
  TemplateFieldSchema,
  TemplateSnapshotSchema,
  type AgentSnapshot,
  type TemplateSnapshot,
} from "@harness/shared";
import { Router, type Response } from "express";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import type { AppDeps } from "../lib/deps.js";
import { conflict, HttpError, notFound } from "../lib/http.js";
import { userId } from "../lib/middleware.js";
import { need, workspaceId } from "../lib/workspace.js";
import { newTemplateId } from "./templates.js";

const Publish = z.object({
  kind: z.enum(LISTING_KINDS),
  sourceId: z.string().min(1).max(100),
  version: z.string().regex(LISTING_VERSION, "use a version like 1.0.0"),
  description: z.string().trim().min(1).max(2_000),
  notes: z.string().trim().max(1_000).default(""),
});
const Browse = z.object({
  q: z.string().trim().max(100).optional(),
  kind: z.enum(LISTING_KINDS).optional(),
  sort: z.enum(["popular", "new"]).default("popular"),
  mine: z.enum(["true", "false"]).optional(),
  page: z.coerce.number().int().min(0).max(1_000).default(0),
  limit: z.coerce.number().int().min(1).max(48).default(24),
});
const Copy = z.object({ version: z.string().regex(LISTING_VERSION).optional() });
const Rate = z.object({ stars: z.number().int().min(1).max(5) });

/** The publishable part of an agent or template in this workspace. Built-in templates aren't publishable. */
async function snapshotOf(db: PrismaClient, kind: (typeof LISTING_KINDS)[number], id: string, ws: string): Promise<AgentSnapshot | TemplateSnapshot> {
  if (kind === "agent") {
    const a = await db.agent.findFirst({ where: { id, workspaceId: ws } });
    if (!a) throw notFound("agent");
    // gitName / gitEmail are someone's identity: left out on purpose.
    return AgentSnapshotSchema.parse({ name: a.name, systemPrompt: a.systemPrompt, model: a.model, tools: a.tools, maxSteps: a.maxSteps, allowOut: a.allowOut });
  }
  const t = await db.template.findFirst({ where: { id, workspaceId: ws } });
  if (!t) throw notFound("template");
  return TemplateSnapshotSchema.parse({
    title: t.title,
    description: t.description,
    category: t.category,
    icon: t.icon,
    prompt: t.prompt,
    fields: TemplateFieldSchema.array().parse(t.fields),
    agent: TemplateAgentSchema.parse(t.agent),
  });
}

/** Refuses text that looks like a credential or contains one of the workspace's secret values. */
async function assertNoSecrets(db: PrismaClient, ws: string, texts: string[]): Promise<void> {
  const text = texts.join("\n");
  const looks = credentialLike(text);
  if (looks) throw new HttpError(400, `this looks like it contains ${looks}: remove it before publishing (keep credentials in workspace secrets)`);
  const names = await secretNames(db, ws);
  if (!names.length || !masterKey()) return;
  let values: Record<string, string>;
  try {
    values = await loadSecrets(db, ws, names);
  } catch {
    // Can't decrypt (key rotated): refuse rather than publish unchecked.
    throw new HttpError(503, "couldn't check this against the workspace secrets; try again later");
  }
  const hit = Object.entries(values).find(([, v]) => v.length >= 4 && text.includes(v));
  if (hit) throw new HttpError(400, `this contains the value of the secret ${hit[0]}: remove it before publishing`);
}

const ratingOf = (l: { ratingSum: number; ratingCount: number }) => (l.ratingCount ? Math.round((l.ratingSum / l.ratingCount) * 10) / 10 : null);

function card(l: Prisma.ListingGetPayload<object>, uid: string) {
  return {
    id: l.id,
    kind: l.kind,
    name: l.name,
    description: l.description,
    latestVersion: l.latestVersion,
    copies: l.copies,
    rating: ratingOf(l),
    ratingCount: l.ratingCount,
    unlisted: l.unlisted,
    // The publisher stays anonymous to others: a listing is public, an email isn't.
    mine: l.publisherId === uid,
    // Only your own listings say what they were published from (the publish dialog finds them by it).
    sourceId: l.publisherId === uid ? l.sourceId : null,
    updatedAt: l.updatedAt,
  };
}

export function marketplaceRoutes({ db }: AppDeps): Router {
  const r = Router();

  /** A listing anyone may see: listed, or unlisted but your own. */
  const visible = async (id: string, uid: string) => {
    const l = await db.listing.findUnique({ where: { id } });
    if (!l || (l.unlisted && l.publisherId !== uid)) throw notFound("listing");
    return l;
  };

  r.get("/", async (req, res) => {
    const q = Browse.parse(req.query);
    const uid = userId(res);
    const where: Prisma.ListingWhereInput = {
      ...(q.mine === "true" ? { publisherId: uid } : { unlisted: false }),
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: "insensitive" } }, { description: { contains: q.q, mode: "insensitive" } }] } : {}),
    };
    const rows = await db.listing.findMany({
      where,
      orderBy: q.sort === "new" ? [{ updatedAt: "desc" }, { id: "asc" }] : [{ copies: "desc" }, { ratingSum: "desc" }, { id: "asc" }],
      skip: q.page * q.limit,
      take: q.limit + 1,
    });
    res.json({ items: rows.slice(0, q.limit).map((l) => card(l, uid)), hasMore: rows.length > q.limit });
  });

  r.get("/:id", async (req, res) => {
    const uid = userId(res);
    const l = await visible(req.params.id!, uid);
    const versions = await db.listingVersion.findMany({ where: { listingId: l.id }, orderBy: { createdAt: "desc" }, select: { version: true, notes: true, createdAt: true, snapshot: true } });
    const mineRating = await db.listingRating.findUnique({ where: { listingId_userId: { listingId: l.id, userId: uid } }, select: { stars: true } });
    res.json({
      ...card(l, uid),
      snapshot: versions[0]?.snapshot ?? null,
      versions: versions.map(({ version, notes, createdAt }) => ({ version, notes, createdAt })),
      myRating: mineRating?.stars ?? null,
    });
  });

  // Publish (or publish a new version). Owners only: it makes the workspace's config public.
  r.post("/", async (req, res) => {
    need(res, "owner");
    const body = Publish.parse(req.body);
    const uid = userId(res);
    const ws = workspaceId(res);
    const snapshot = await snapshotOf(db, body.kind, body.sourceId, ws);
    await assertNoSecrets(db, ws, [JSON.stringify(snapshot), body.description, body.notes]);
    const name = "name" in snapshot ? snapshot.name : snapshot.title;

    const existing = await db.listing.findUnique({ where: { kind_sourceId: { kind: body.kind, sourceId: body.sourceId } } });
    if (existing && existing.sourceWorkspaceId !== ws) throw conflict("this item is already published from another workspace");
    if (existing && compareVersions(body.version, existing.latestVersion) <= 0) {
      throw conflict(`version must be higher than ${existing.latestVersion}`);
    }
    const listing = await db.$transaction(async (tx) => {
      const l = existing
        ? await tx.listing.update({ where: { id: existing.id }, data: { name, description: body.description, latestVersion: body.version, unlisted: false } })
        : await tx.listing.create({ data: { kind: body.kind, name, description: body.description, sourceWorkspaceId: ws, sourceId: body.sourceId, publisherId: uid, latestVersion: body.version } });
      await tx.listingVersion.create({ data: { listingId: l.id, version: body.version, notes: body.notes, snapshot: snapshot as Prisma.InputJsonObject } });
      return l;
    });
    await audit(db, res, { action: "marketplace.publish", targetType: "listing", targetId: listing.id, meta: { kind: body.kind, sourceId: body.sourceId, version: body.version, name } });
    res.status(existing ? 200 : 201).json(card(listing, uid));
  });

  // Unpublish: hidden from browsing and copying. Copies already made stay where they are.
  r.delete("/:id", async (req, res) => {
    const uid = userId(res);
    const l = await db.listing.findUnique({ where: { id: req.params.id! } });
    if (!l || l.publisherId !== uid) throw notFound("listing");
    await db.listing.update({ where: { id: l.id }, data: { unlisted: true } });
    await audit(db, res, { action: "marketplace.unpublish", workspaceId: l.sourceWorkspaceId, targetType: "listing", targetId: l.id, meta: { name: l.name } });
    res.json({ ok: true });
  });

  // Copy into the active workspace as a new agent or template. Members and up, like creating one.
  r.post("/:id/copy", async (req, res) => {
    need(res, "member");
    const { version } = Copy.parse(req.body ?? {});
    const l = await db.listing.findUnique({ where: { id: req.params.id! } });
    if (!l || l.unlisted) throw notFound("listing");
    const v = await db.listingVersion.findUnique({ where: { listingId_version: { listingId: l.id, version: version ?? l.latestVersion } } });
    if (!v) throw notFound("version");
    const created = await copyInto(db, res, l.kind, v.snapshot);
    await db.listing.update({ where: { id: l.id }, data: { copies: { increment: 1 } } });
    await audit(db, res, { action: "marketplace.copy", targetType: l.kind, targetId: created.id, meta: { listingId: l.id, version: v.version, name: l.name } });
    res.status(201).json({ kind: l.kind, id: created.id, listingId: l.id, version: v.version });
  });

  r.put("/:id/rating", async (req, res) => {
    const uid = userId(res);
    const { stars } = Rate.parse(req.body);
    const l = await visible(req.params.id!, uid);
    if (l.publisherId === uid) throw new HttpError(403, "you can't rate your own listing");
    // Upsert, then recount from the rows: concurrent ratings can't drift the totals.
    const updated = await db.$transaction(async (tx) => {
      await tx.listingRating.upsert({ where: { listingId_userId: { listingId: l.id, userId: uid } }, create: { listingId: l.id, userId: uid, stars }, update: { stars } });
      const agg = await tx.listingRating.aggregate({ where: { listingId: l.id }, _sum: { stars: true }, _count: { _all: true } });
      return tx.listing.update({ where: { id: l.id }, data: { ratingSum: agg._sum.stars ?? 0, ratingCount: agg._count._all } });
    });
    res.json({ rating: ratingOf(updated), ratingCount: updated.ratingCount, myRating: stars });
  });

  return r;
}

/** Creates the agent or template from a stored snapshot (re-validated: rows are data, not trusted code). */
async function copyInto(db: PrismaClient, res: Response, kind: string, raw: Prisma.JsonValue): Promise<{ id: string }> {
  const ws = workspaceId(res);
  if (kind === "agent") {
    const s = AgentSnapshotSchema.parse(raw);
    return db.agent.create({ data: { ...s, userId: userId(res), workspaceId: ws }, select: { id: true } });
  }
  const s = TemplateSnapshotSchema.parse(raw);
  return db.template.create({
    data: { id: newTemplateId(s.title), workspaceId: ws, title: s.title, description: s.description, category: s.category, icon: s.icon, prompt: s.prompt, fields: s.fields, agent: s.agent, sortOrder: 1000 },
    select: { id: true },
  });
}
