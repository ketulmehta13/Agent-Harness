// Workspaces, members and invites (feature 16).
//
// Invites are links: the owner makes one for an email address and role, the API returns the link once,
// and the owner passes it on. No email is sent. Only a SHA-256 of the token is stored, so a database
// read can't be turned into working links. Accepting needs a signed-in account with the invited address.
import { createHash, randomBytes } from "node:crypto";
import { ensurePersonalWorkspace, roleIn, type PrismaClient } from "@harness/db";
import { INVITE_TTL_DAYS, ROLES, roleAtLeast, type Role } from "@harness/shared/workspace";
import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../lib/deps.js";
import { conflict, HttpError, notFound } from "../lib/http.js";
import { userId } from "../lib/middleware.js";
import { audit } from "../lib/audit.js";

const Name = z.object({ name: z.string().trim().min(1).max(80) });
const RoleBody = z.object({ role: z.enum(ROLES) });
const NewInvite = z.object({ email: z.email().max(254).transform((e) => e.toLowerCase()), role: z.enum(ROLES) });

const emailOf = async (db: PrismaClient, id: string) => (await db.user.findUnique({ where: { id }, select: { email: true } }))?.email ?? null;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** The caller's role in workspace `id`; not a member = 404 (no hint it exists), too small a role = 403. */
async function requireRole(db: PrismaClient, uid: string, id: string, min: Role): Promise<Role> {
  const role = await roleIn(db, uid, id);
  if (!role) throw notFound("workspace");
  if (!roleAtLeast(role, min)) throw new HttpError(403, `this needs the ${min} role in the workspace`);
  return role;
}

/** A change that would leave the workspace with no owner is refused: someone must be able to manage it. */
async function assertOtherOwner(db: PrismaClient, workspaceId: string, leaving: string) {
  const owners = await db.membership.count({ where: { workspaceId, role: "owner", userId: { not: leaving } } });
  if (!owners) throw conflict("a workspace needs at least one owner: make someone else owner first");
}

export function workspaceRoutes({ db, config }: AppDeps): Router {
  const r = Router();

  r.get("/", async (_req, res) => {
    const uid = userId(res);
    await ensurePersonalWorkspace(db, uid);
    const rows = await db.membership.findMany({
      where: { userId: uid },
      include: { workspace: { select: { id: true, name: true, personal: true, _count: { select: { memberships: true } } } } },
    });
    const items = rows
      .map((m) => ({ id: m.workspace.id, name: m.workspace.name, personal: m.workspace.personal, role: m.role, members: m.workspace._count.memberships }))
      // Personal first, then by name.
      .sort((a, b) => Number(b.personal) - Number(a.personal) || a.name.localeCompare(b.name));
    res.json({ items });
  });

  r.post("/", async (req, res) => {
    const { name } = Name.parse(req.body);
    const ws = await db.workspace.create({ data: { name, memberships: { create: { userId: userId(res), role: "owner" } } } });
    await audit(db, res, { action: "workspace.create", workspaceId: ws.id, targetType: "workspace", targetId: ws.id, meta: { name } });
    res.status(201).json({ id: ws.id, name: ws.name, personal: false, role: "owner", members: 1 });
  });

  r.patch("/:id", async (req, res) => {
    const { name } = Name.parse(req.body);
    await requireRole(db, userId(res), req.params.id!, "owner");
    const ws = await db.workspace.update({ where: { id: req.params.id! }, data: { name } });
    await audit(db, res, { action: "workspace.rename", workspaceId: ws.id, targetType: "workspace", targetId: ws.id, meta: { name } });
    res.json({ id: ws.id, name: ws.name });
  });

  r.get("/:id/members", async (req, res) => {
    await requireRole(db, userId(res), req.params.id!, "viewer");
    const rows = await db.membership.findMany({
      where: { workspaceId: req.params.id! },
      include: { user: { select: { email: true } } },
      orderBy: { createdAt: "asc" },
    });
    res.json({ items: rows.map((m) => ({ userId: m.userId, email: m.user.email, role: m.role, joinedAt: m.createdAt })) });
  });

  r.patch("/:id/members/:userId", async (req, res) => {
    const { role } = RoleBody.parse(req.body);
    const id = req.params.id!;
    const target = req.params.userId!;
    await requireRole(db, userId(res), id, "owner");
    const current = await roleIn(db, target, id);
    if (!current) throw notFound("member");
    if (current === "owner" && role !== "owner") await assertOtherOwner(db, id, target);
    await db.membership.update({ where: { workspaceId_userId: { workspaceId: id, userId: target } }, data: { role } });
    await audit(db, res, { action: "member.role", workspaceId: id, targetType: "user", targetId: target, meta: { from: current, to: role, email: await emailOf(db, target) } });
    res.json({ userId: target, role });
  });

  // Owners remove anyone; anyone may leave. A personal workspace keeps its owner.
  r.delete("/:id/members/:userId", async (req, res) => {
    const id = req.params.id!;
    const target = req.params.userId!;
    const uid = userId(res);
    await requireRole(db, uid, id, target === uid ? "viewer" : "owner");
    const current = await roleIn(db, target, id);
    if (!current) throw notFound("member");
    if (current === "owner") await assertOtherOwner(db, id, target);
    await db.membership.delete({ where: { workspaceId_userId: { workspaceId: id, userId: target } } });
    await audit(db, res, { action: target === uid ? "member.leave" : "member.remove", workspaceId: id, targetType: "user", targetId: target, meta: { role: current, email: await emailOf(db, target) } });
    res.json({ ok: true });
  });

  r.get("/:id/invites", async (req, res) => {
    await requireRole(db, userId(res), req.params.id!, "owner");
    const items = await db.invite.findMany({
      where: { workspaceId: req.params.id!, acceptedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
    res.json({ items });
  });

  r.post("/:id/invites", async (req, res) => {
    const { email, role } = NewInvite.parse(req.body);
    const id = req.params.id!;
    const uid = userId(res);
    await requireRole(db, uid, id, "owner");
    const ws = await db.workspace.findUniqueOrThrow({ where: { id }, select: { personal: true } });
    if (ws.personal) throw new HttpError(400, "a personal workspace can't be shared: create a team workspace and invite people there");
    const member = await db.membership.findFirst({ where: { workspaceId: id, user: { email } } });
    if (member) throw conflict(`${email} is already a member`);
    const token = randomBytes(24).toString("base64url");
    const invite = await db.invite.create({
      data: { workspaceId: id, email, role, tokenHash: hashToken(token), invitedById: uid, expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000) },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
    });
    await audit(db, res, { action: "invite.create", workspaceId: id, targetType: "invite", targetId: invite.id, meta: { email, role } });
    // The only time the token is returned: the owner copies the link and sends it themselves.
    res.status(201).json({ invite, url: `${config.webOrigin}/invite/${token}` });
  });

  r.delete("/:id/invites/:inviteId", async (req, res) => {
    await requireRole(db, userId(res), req.params.id!, "owner");
    const { count } = await db.invite.deleteMany({ where: { id: req.params.inviteId!, workspaceId: req.params.id! } });
    if (!count) throw notFound("invite");
    await audit(db, res, { action: "invite.revoke", workspaceId: req.params.id!, targetType: "invite", targetId: req.params.inviteId! });
    res.json({ ok: true });
  });

  return r;
}

/** GET /invites/:token (what am I joining?) and POST /invites/:token/accept. */
export function inviteRoutes({ db }: AppDeps): Router {
  const r = Router();

  const load = async (token: string) => {
    const invite = await db.invite.findUnique({ where: { tokenHash: hashToken(token) }, include: { workspace: { select: { id: true, name: true } } } });
    if (!invite) throw notFound("invite");
    return invite;
  };

  r.get("/:token", async (req, res) => {
    const i = await load(req.params.token!);
    res.json({
      workspace: i.workspace,
      email: i.email,
      role: i.role,
      expired: i.expiresAt <= new Date(),
      accepted: i.acceptedAt !== null,
    });
  });

  r.post("/:token/accept", async (req, res) => {
    const uid = userId(res);
    const i = await load(req.params.token!);
    if (i.acceptedAt) throw conflict("this invite was already used");
    if (i.expiresAt <= new Date()) throw new HttpError(410, "this invite has expired: ask for a new one");
    const user = await db.user.findUniqueOrThrow({ where: { id: uid }, select: { email: true } });
    if (user.email.toLowerCase() !== i.email) throw new HttpError(403, `this invite is for ${i.email}: sign in with that account to accept it`);
    const role = i.role as Role;
    const current = await roleIn(db, uid, i.workspaceId);
    await db.$transaction([
      // Joining never lowers a role someone already has.
      db.membership.upsert({
        where: { workspaceId_userId: { workspaceId: i.workspaceId, userId: uid } },
        create: { workspaceId: i.workspaceId, userId: uid, role },
        update: current && roleAtLeast(current, role) ? {} : { role },
      }),
      db.invite.update({ where: { id: i.id }, data: { acceptedAt: new Date() } }),
    ]);
    await audit(db, res, { action: "invite.accept", workspaceId: i.workspaceId, targetType: "invite", targetId: i.id, meta: { role, previousRole: current } });
    res.json({ workspace: i.workspace, role: current && roleAtLeast(current, role) ? current : role });
  });

  return r;
}
