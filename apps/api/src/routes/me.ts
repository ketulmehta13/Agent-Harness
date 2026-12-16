import { Router } from "express";
import type { AppDeps } from "../lib/deps.js";
import { notFound } from "../lib/http.js";
import { userId } from "../lib/middleware.js";

/** GET /me: the signed-in user and which integrations are configured (never the keys themselves). */
export function meRoutes({ db, config }: AppDeps): Router {
  const r = Router();
  r.get("/", async (_req, res) => {
    const user = await db.user.findUnique({ where: { id: userId(res) }, select: { id: true, email: true, createdAt: true } });
    if (!user) throw notFound("user");
    res.json({ user, integrations: config.integrations ?? null });
  });
  return r;
}
