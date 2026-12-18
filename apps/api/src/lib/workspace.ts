// Workspace context and role checks (feature 16), used by every authenticated route.
//
// The active workspace comes from the X-Workspace-Id header (the dashboard's switcher); without it, the
// user's personal workspace. Lists and new resources use the active workspace. A run addressed by id is
// checked against its own workspace instead, so a link (from Telegram, email, another tab) keeps working
// whichever workspace is active, for anyone who belongs there.
import { ensurePersonalWorkspace, personalWorkspaceId, roleIn, type PrismaClient, type Run } from "@harness/db";
import { roleAtLeast, WORKSPACE_HEADER, type Role } from "@harness/shared/workspace";
import type { RequestHandler, Response } from "express";
import { HttpError, notFound } from "./http.js";
import { userId } from "./middleware.js";

export function workspaceContext(db: PrismaClient): RequestHandler {
  return async (req, res, next) => {
    const uid = userId(res);
    const header = req.headers[WORKSPACE_HEADER];
    const asked = typeof header === "string" && header.trim() ? header.trim() : null;
    const id = asked ?? personalWorkspaceId(uid);
    let role = await roleIn(db, uid, id);
    // Accounts from before feature 16 (or made by scripts) get their personal workspace on first use.
    if (!role && id === personalWorkspaceId(uid)) {
      await ensurePersonalWorkspace(db, uid);
      role = "owner";
    }
    if (!role) throw new HttpError(403, "you are not a member of this workspace");
    res.locals.workspaceId = id;
    res.locals.role = role;
    next();
  };
}

export const workspaceId = (res: Response): string => res.locals.workspaceId as string;
export const role = (res: Response): Role => res.locals.role as Role;

function forbidden(min: Role, have: Role | null): HttpError {
  return new HttpError(403, `this needs the ${min} role in the workspace${have ? ` (you are ${a(have)})` : ""}`);
}
const a = (r: Role) => (r === "owner" || r === "approver" ? `an ${r}` : `a ${r}`);

/** Throws 403 unless the caller's role in the active workspace is at least `min`. */
export function need(res: Response, min: Role): void {
  if (!roleAtLeast(role(res), min)) throw forbidden(min, role(res));
}

/** Default rule for workspace resources: reading needs viewer, any change needs member. Routes needing more call need(). */
export const methodPolicy: RequestHandler = (req, res, next) => {
  need(res, req.method === "GET" || req.method === "HEAD" ? "viewer" : "member");
  next();
};

/** The caller's role for a run: in its workspace, or owner of a pre-workspace run they started. */
export async function roleForRun(db: PrismaClient, uid: string, run: Pick<Run, "userId" | "workspaceId">): Promise<Role | null> {
  if (run.workspaceId) return roleIn(db, uid, run.workspaceId);
  return run.userId === uid ? "owner" : null;
}

/**
 * The run, if the caller may act on it with role `min`. Not a member at all = "not found" (no hint that
 * the run exists); a member with too small a role = 403 with the reason.
 */
export async function runAccess(db: PrismaClient, uid: string, id: string, min: Role): Promise<{ run: Run; role: Role }> {
  const run = await db.run.findUnique({ where: { id } });
  const r = run ? await roleForRun(db, uid, run) : null;
  if (!run || !r) throw notFound("run");
  if (!roleAtLeast(r, min)) throw forbidden(min, r);
  return { run, role: r };
}
