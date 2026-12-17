import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../lib/deps.js";
import { HttpError, notFound } from "../lib/http.js";
import { LINK_TTL_MS, newLinkCode } from "../lib/telegram.js";
import { userId } from "../lib/middleware.js";

/** GET /me: the signed-in user and which integrations are configured (never the keys themselves). */
export function meRoutes({ db, config }: AppDeps): Router {
  const r = Router();
  r.get("/", async (_req, res) => {
    const user = await db.user.findUnique({ where: { id: userId(res) }, select: { id: true, email: true, createdAt: true } });
    if (!user) throw notFound("user");
    res.json({ user, integrations: config.integrations ?? null });
  });

  // Notification settings. "available" = the server has the channel set up; the rest is the user's choice.
  r.get("/notifications", async (_req, res) => {
    const u = await db.user.findUnique({ where: { id: userId(res) }, select: { email: true, telegramChatId: true, notifyEmail: true } });
    if (!u) throw notFound("user");
    res.json({
      telegram: { available: Boolean(config.telegram), linked: Boolean(u.telegramChatId), botUsername: config.telegram?.botUsername ?? null },
      email: { available: Boolean(config.emailNotifications), enabled: u.notifyEmail, address: u.email },
    });
  });

  r.put("/notifications", async (req, res) => {
    const { email } = z.object({ email: z.boolean() }).parse(req.body);
    await db.user.update({ where: { id: userId(res) }, data: { notifyEmail: email } });
    res.json({ ok: true });
  });

  // A one-time code for the bot's /start. Each call replaces the previous code.
  r.post("/telegram/link", async (_req, res) => {
    if (!config.telegram) throw new HttpError(503, "Telegram is not configured on this server (TELEGRAM_BOT_TOKEN)");
    const code = newLinkCode();
    await db.user.update({ where: { id: userId(res) }, data: { telegramLinkCode: code } });
    const bot = config.telegram.botUsername;
    res.json({
      code,
      url: bot ? `https://t.me/${bot}?start=${code}` : null,
      expiresAt: new Date(Date.now() + LINK_TTL_MS).toISOString(),
    });
  });

  r.delete("/telegram", async (_req, res) => {
    await db.user.update({ where: { id: userId(res) }, data: { telegramChatId: null, telegramLinkCode: null } });
    res.json({ ok: true });
  });
  return r;
}
