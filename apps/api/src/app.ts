import express, { type Express } from "express";
import type { AppDeps } from "./lib/deps.js";
import { errorHandler, notFound } from "./lib/http.js";
import { cors, requireAuth } from "./lib/middleware.js";
import { agentRoutes } from "./routes/agents.js";
import { authRoutes } from "./routes/auth.js";
import { meRoutes } from "./routes/me.js";
import { messageRoutes } from "./routes/messages.js";
import { runRoutes } from "./routes/runs.js";
import { scheduleRoutes } from "./routes/schedules.js";
import { usageRoutes } from "./routes/usage.js";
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
  app.get("/health", (_req, res) => void res.json({ ok: true }));
  app.use("/auth", authRoutes(deps));

  const auth = requireAuth(deps.tokens);
  app.use("/me", auth, meRoutes(deps));
  app.use("/agents", auth, agentRoutes(deps));
  app.use("/runs", auth, runRoutes(deps));
  app.use("/schedules", auth, scheduleRoutes(deps));
  app.use("/messages", auth, messageRoutes(deps));
  app.use("/usage", auth, usageRoutes(deps));

  app.use(() => {
    throw notFound("route");
  });
  app.use(errorHandler);
  return app;
}
