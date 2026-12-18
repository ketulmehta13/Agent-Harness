// Workspaces and memberships (feature 16). Each user has a personal workspace with a predictable id, so
// code that only knows a user id (cron, webhooks, scripts) can still place a run without a lookup.
import type { PrismaClient } from "@prisma/client";

type Db = Pick<PrismaClient, "workspace" | "membership">;
export type RoleName = "viewer" | "member" | "approver" | "owner";

export const personalWorkspaceId = (userId: string) => `ws_${userId}`;

/** Creates the user's personal workspace and owner membership if missing. Idempotent and race-safe (upserts). */
export async function ensurePersonalWorkspace(db: Db, userId: string): Promise<string> {
  const id = personalWorkspaceId(userId);
  await db.workspace.upsert({ where: { id }, create: { id, name: "Personal", personal: true }, update: {} });
  await db.membership.upsert({
    where: { workspaceId_userId: { workspaceId: id, userId } },
    create: { workspaceId: id, userId, role: "owner" },
    update: {},
  });
  return id;
}

/** The user's role in a workspace, or null when they aren't a member. */
export async function roleIn(db: Pick<PrismaClient, "membership">, userId: string, workspaceId: string): Promise<RoleName | null> {
  const m = await db.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, select: { role: true } });
  return (m?.role as RoleName | undefined) ?? null;
}
