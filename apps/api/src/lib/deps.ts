import type { PrismaClient } from "@harness/db";
import type { ApiConfig } from "../config.js";
import type { RunControl } from "../services/control.js";
import type { EventBus } from "../services/events.js";
import type { TokenSigner } from "./jwt.js";
import type { TelegramApi } from "./telegram.js";

/** Everything the routes use, passed in so tests can swap Temporal and Redis for fakes. */
export type AppDeps = {
  db: PrismaClient;
  control: RunControl;
  events: EventBus;
  config: ApiConfig;
  tokens: TokenSigner;
  /** Readiness probes besides Postgres (e.g. redis, temporal), for GET /health/ready. Each rejects when down. */
  checks?: Record<string, () => Promise<unknown>>;
  /** Replies to Telegram updates; set when TELEGRAM_BOT_TOKEN is. Tests pass a fake. */
  telegram?: TelegramApi;
  /** Receives work that continues after the response (webhook processing). Tests await it. */
  track?: (work: Promise<unknown>) => void;
};
