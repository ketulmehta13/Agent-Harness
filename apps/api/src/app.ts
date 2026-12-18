import express, { type Express } from "express";
import type { AppDeps } from "./lib/deps.js";
import { errorHandler, notFound } from "./lib/http.js";
import { readiness } from "./lib/health.js";
import { cors, requireAuth } from "./lib/middleware.js";
import { methodPolicy, workspaceContext } from "./lib/workspace.js";
import { inviteRoutes, workspaceRoutes } from "./routes/workspaces.js";
import { agentRoutes } from "./routes/agents.js";
import { authRoutes } from "./routes/auth.js";
import { connectorRoutes } from "./routes/connectors.js";
import { fileRoutes, runFileRoutes } from "./routes/files.js";
import { memoryRoutes } from "./routes/memory.js";
import { meRoutes } from "./routes/me.js";
import { messageRoutes } from "./routes/messages.js";
import { runRoutes } from "./routes/runs.js";
import { scheduleRoutes } from "./routes/schedules.js";
import { secretRoutes } from "./routes/secrets.js";
import { auditRoutes } from "./routes/audit.js";
import { marketplaceRoutes } from "./routes/marketplace.js";
import { templateRoutes } from "./routes/templates.js";
import { usageRoutes } from "./routes/usage.js";
import { voiceAuth, voiceRoutes } from "./routes/voice.js";
import { webhookRoutes } from "./routes/webhooks.js";

/** Builds the control-plane app. No listening and no connections here: index.ts owns those, tests pass fakes. */
export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(cors(deps.config.webOrigin));

  // Before express.json(): webhooks verify a signature over the raw body. Authenticated by that
  // signature, not a JWT.
  app.use("/webhooks", webhookRoutes(deps));

  app.use(express.json({ limit: "1mb" }));
  // Liveness (the process answers) vs readiness (its dependencies answer too). Container health checks
  // use /health, so a Redis blip doesn't restart the API; load balancers and deploy checks use /health/ready.
  app.get("/health", (_req, res) => void res.json({ ok: true }));
  app.get("/health/ready", async (_req, res) => {
    const r = await readiness({ db: () => deps.db.$queryRaw`SELECT 1`, ...deps.checks });
    res.status(r.ok ? 200 : 503).json(r);
  });
  app.use("/auth", authRoutes(deps));

  // Every authenticated route runs in a workspace (feature 16): workspaceContext checks membership of the
  // active one. Workspace resources then need viewer to read and member to change (methodPolicy); runs
  // check the role in the run's own workspace per route (approvals need approver). Personal resources
  // (profile, keys, memory, inbox, connectors, usage) stay scoped to the signed-in user.
  const auth = [requireAuth(deps.tokens), workspaceContext(deps.db)];
  app.use("/me", auth, meRoutes(deps));
  app.use("/workspaces", auth, workspaceRoutes(deps));
  app.use("/invites", auth, inviteRoutes(deps));
  app.use("/agents", auth, methodPolicy, agentRoutes(deps));
  app.use("/files", auth, methodPolicy, fileRoutes(deps));
  app.use("/runs/:id/files", auth, runFileRoutes(deps));
  app.use("/runs", auth, runRoutes(deps));
  app.use("/schedules", auth, methodPolicy, scheduleRoutes(deps));
  app.use("/messages", auth, messageRoutes(deps));
  app.use("/usage", auth, usageRoutes(deps));
  app.use("/templates", auth, methodPolicy, templateRoutes(deps));
  app.use("/connectors", auth, connectorRoutes(deps));
  app.use("/memory", auth, memoryRoutes(deps));
  app.use("/secrets", auth, secretRoutes(deps));
  app.use("/audit", auth, auditRoutes(deps));
  app.use("/marketplace", auth, marketplaceRoutes(deps));
  // The /voice page (JWT) and an outside voice assistant (a voice key, accepted here only).
  app.use("/voice", voiceAuth(deps), voiceRoutes(deps));

  app.use(() => {
    throw notFound("route");
  });
  app.use(errorHandler);
  return app;
}
