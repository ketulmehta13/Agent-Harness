import { z } from "zod";

// Empty strings in .env mean "not set".
const optional = z
  .string()
  .optional()
  .transform((v) => (v?.trim() ? v.trim() : undefined));

const Env = z.object({
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters (use a long random string)"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  /** The dashboard's origin, the only one CORS allows. */
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  GITHUB_WEBHOOK_SECRET: optional,
  /** The agent that handles GitHub webhook runs; runs belong to its owner. */
  GITHUB_WEBHOOK_AGENT_ID: optional,
});

export type ApiConfig = {
  jwtSecret: string;
  port: number;
  webOrigin: string;
  githubWebhookSecret?: string;
  githubWebhookAgentId?: string;
};

/** Reads and validates the API's settings. Fails fast at startup instead of on the first request. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const e = Env.parse(env);
  return {
    jwtSecret: e.JWT_SECRET,
    port: e.API_PORT,
    webOrigin: e.WEB_ORIGIN,
    ...(e.GITHUB_WEBHOOK_SECRET ? { githubWebhookSecret: e.GITHUB_WEBHOOK_SECRET } : {}),
    ...(e.GITHUB_WEBHOOK_AGENT_ID ? { githubWebhookAgentId: e.GITHUB_WEBHOOK_AGENT_ID } : {}),
  };
}
