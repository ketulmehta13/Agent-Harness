import { LLM_KEY_PROVIDERS, masterKey, saveLlmKey } from "@harness/db";
import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../lib/deps.js";
import { HttpError, notFound } from "../lib/http.js";
import { LINK_TTL_MS, newLinkCode } from "../lib/telegram.js";
import { userId } from "../lib/middleware.js";
import { audit } from "../lib/audit.js";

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
    await audit(db, res, { action: "notifications.update", workspaceId: "personal", meta: { email } });
    res.json({ ok: true });
  });

  // A one-time code for the bot's /start. Each call replaces the previous code.
  r.post("/telegram/link", async (_req, res) => {
    if (!config.telegram) throw new HttpError(503, "Telegram is not configured on this server (TELEGRAM_BOT_TOKEN)");
    const code = newLinkCode();
    await db.user.update({ where: { id: userId(res) }, data: { telegramLinkCode: code } });
    await audit(db, res, { action: "telegram.link", workspaceId: "personal" });
    const bot = config.telegram.botUsername;
    res.json({
      code,
      url: bot ? `https://t.me/${bot}?start=${code}` : null,
      expiresAt: new Date(Date.now() + LINK_TTL_MS).toISOString(),
    });
  });

  // Bring your own key. Responses carry the provider and last 4 characters only: the key itself is
  // write-only (rule 4), and only the worker decrypts it, just before a model call.
  const Provider = z.enum(LLM_KEY_PROVIDERS);
  // Provider keys are one token of printable ASCII; this also keeps a pasted "Bearer ..." or newline out.
  const SetKey = z.object({ key: z.string().trim().min(8).max(512).regex(/^[\x21-\x7e]+$/, "a key is one word with no spaces") });
  const requireVault = () => {
    if (!masterKey()) throw new HttpError(503, "Saving your own keys needs SECRETS_MASTER_KEY on this server");
  };

  r.get("/llm-keys", async (_req, res) => {
    const keys = await db.llmKey.findMany({
      where: { userId: userId(res) },
      select: { provider: true, last4: true, createdAt: true, updatedAt: true },
      orderBy: { provider: "asc" },
    });
    res.json({ keys, available: masterKey() !== null, activeProvider: config.integrations?.llmProvider ?? null });
  });

  r.put("/llm-keys/:provider", async (req, res) => {
    requireVault();
    const provider = Provider.parse(req.params.provider);
    const { key } = SetKey.parse(req.body);
    const saved = await saveLlmKey(db, userId(res), provider, key);
    // Provider and last 4 only, as everywhere else the key shows up.
    await audit(db, res, { action: "llm_key.set", workspaceId: "personal", targetType: "llm_key", targetId: provider, meta: { last4: saved.last4 } });
    res.json({ key: saved });
  });

  r.delete("/llm-keys/:provider", async (req, res) => {
    const provider = Provider.parse(req.params.provider);
    const { count } = await db.llmKey.deleteMany({ where: { userId: userId(res), provider } });
    if (!count) throw notFound("key");
    await audit(db, res, { action: "llm_key.delete", workspaceId: "personal", targetType: "llm_key", targetId: provider });
    res.json({ ok: true });
  });

  r.delete("/telegram", async (_req, res) => {
    await db.user.update({ where: { id: userId(res) }, data: { telegramChatId: null, telegramLinkCode: null } });
    await audit(db, res, { action: "telegram.unlink", workspaceId: "personal" });
    res.json({ ok: true });
  });
  return r;
}
