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
  /** The old secret, accepted too while a rotation is in progress. Remove it once GitHub uses the new one. */
  GITHUB_WEBHOOK_SECRET_PREVIOUS: optional,
  /** The agent that handles GitHub webhook runs; runs belong to its owner. */
  GITHUB_WEBHOOK_AGENT_ID: optional,
});

/** Which integrations are set up: booleans only. Key values never leave the server (rule 4). */
export type Integrations = {
  llmProvider: "groq" | "claude";
  groq: boolean;
  anthropic: boolean;
  e2b: boolean;
  sandbox: "local" | "e2b";
  githubWebhook: boolean;
};

export type ApiConfig = {
  jwtSecret: string;
  port: number;
  webOrigin: string;
  githubWebhookSecret?: string;
  githubWebhookSecretPrevious?: string;
  githubWebhookAgentId?: string;
  integrations?: Integrations;
};

const isSet = (v: string | undefined) => Boolean(v?.trim());

/** Reads and validates the API's settings. Fails fast at startup instead of on the first request. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const e = Env.parse(env);
  return {
    jwtSecret: e.JWT_SECRET,
    port: e.API_PORT,
    webOrigin: e.WEB_ORIGIN,
    ...(e.GITHUB_WEBHOOK_SECRET ? { githubWebhookSecret: e.GITHUB_WEBHOOK_SECRET } : {}),
    // A previous secret alone means nothing: there is no rotation without a current secret.
    ...(e.GITHUB_WEBHOOK_SECRET && e.GITHUB_WEBHOOK_SECRET_PREVIOUS ? { githubWebhookSecretPrevious: e.GITHUB_WEBHOOK_SECRET_PREVIOUS } : {}),
    ...(e.GITHUB_WEBHOOK_AGENT_ID ? { githubWebhookAgentId: e.GITHUB_WEBHOOK_AGENT_ID } : {}),
    integrations: {
      // Same default as the worker's providerFromEnv.
      llmProvider: env.LLM_PROVIDER === "claude" || (!env.LLM_PROVIDER && !isSet(env.GROQ_API_KEY)) ? "claude" : "groq",
      groq: isSet(env.GROQ_API_KEY),
      anthropic: isSet(env.ANTHROPIC_API_KEY),
      e2b: isSet(env.E2B_API_KEY),
      sandbox: env.SANDBOX === "e2b" ? "e2b" : "local",
      githubWebhook: Boolean(e.GITHUB_WEBHOOK_SECRET),
    },
  };
}
