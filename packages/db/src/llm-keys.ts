// Users' own LLM keys ("bring your own key"). Stored encrypted (crypto.ts); shared by the API, which saves
// them, and the worker, which decrypts one just before a model call on that user's behalf.
import type { PrismaClient } from "@prisma/client";
import { decryptSecret, encryptSecret, lastFour } from "./crypto.js";

/** Same names as LLM_PROVIDER, so the worker looks up the key for whichever provider it is configured with. */
export const LLM_KEY_PROVIDERS = ["groq", "claude"] as const;
export type LlmKeyProvider = (typeof LLM_KEY_PROVIDERS)[number];

/** GCM additional data: a ciphertext copied into another user's (or provider's) row will not decrypt. */
export const llmKeyContext = (userId: string, provider: LlmKeyProvider) => `llmkey:${userId}:${provider}`;

type Db = Pick<PrismaClient, "llmKey">;

export async function saveLlmKey(db: Db, userId: string, provider: LlmKeyProvider, key: string, env: NodeJS.ProcessEnv = process.env) {
  const ciphertext = encryptSecret(key, llmKeyContext(userId, provider), env);
  const data = { ciphertext, last4: lastFour(key) };
  return db.llmKey.upsert({
    where: { userId_provider: { userId, provider } },
    create: { userId, provider, ...data },
    update: data,
    select: { provider: true, last4: true, createdAt: true, updatedAt: true },
  });
}

/** The user's plaintext key for `provider`, or null when they haven't saved one. Throws if it can't be decrypted. */
export async function loadLlmKey(db: Db, userId: string, provider: LlmKeyProvider, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const row = await db.llmKey.findUnique({ where: { userId_provider: { userId, provider } }, select: { ciphertext: true } });
  return row ? decryptSecret(row.ciphertext, llmKeyContext(userId, provider), env) : null;
}
