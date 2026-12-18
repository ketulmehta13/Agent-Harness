// API entrypoint: connects to Postgres, Temporal and Redis, then serves the control plane.
import { Client, Connection } from "@temporalio/client";
import { prisma } from "@harness/db";
import { isDesktopSandbox, openVncStream } from "@harness/sandbox";
import { createApp } from "./app.js";
import { configFromEnv } from "./config.js";
import { tokenSigner } from "./lib/jwt.js";
import { attachVncProxy } from "./lib/vnc.js";
import { telegramApi } from "./lib/telegram.js";
import { redisEventBus } from "./services/events.js";
import { ensureTemplates } from "./services/templates.js";
import { temporalControl } from "./services/temporal.js";

const config = configFromEnv();
await ensureTemplates(prisma);
const connection = await Connection.connect({ address: process.env.TEMPORAL_ADDRESS || "localhost:7233" });
const events = redisEventBus(process.env.REDIS_URL || "redis://localhost:6379");

const tokens = tokenSigner(config.jwtSecret);
const app = createApp({
  db: prisma,
  control: temporalControl(new Client({ connection, namespace: "default" })),
  events,
  config,
  tokens,
  ...(config.telegram ? { telegram: telegramApi(config.telegram.botToken) } : {}),
  checks: { redis: () => events.ping(), temporal: () => connection.workflowService.getSystemInfo({}) },
});

const server = app.listen(config.port, () => {
  console.log(`[api] listening on http://localhost:${config.port} (CORS origin ${config.webOrigin})`);
  if (!config.githubWebhookSecret) console.log("[api] GITHUB_WEBHOOK_SECRET unset: /webhooks/github answers 503");
  if (config.telegram && !config.telegram.webhookSecret) console.log("[api] TELEGRAM_WEBHOOK_SECRET unset: /webhooks/telegram answers 503");
});

// Live view of desktop runs (WebSocket upgrade on /runs/:id/vnc).
attachVncProxy(server, { db: prisma, tokens, webOrigin: config.webOrigin, opener: { isDesktop: isDesktopSandbox, open: openVncStream } });

// Close cleanly on Ctrl+C so open SSE streams end and connections are released.
const shutdown = () => {
  server.close();
  server.closeAllConnections();
  void Promise.allSettled([events.close(), connection.close(), prisma.$disconnect()]).then(() => process.exit(0));
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
