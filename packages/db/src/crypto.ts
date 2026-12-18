// Encryption at rest for secrets the harness stores (users' LLM keys, vault secrets): AES-256-GCM with
// Node's crypto and a master key from SECRETS_MASTER_KEY (32 bytes, base64). Only ciphertext goes in the
// database; plaintext exists in memory just long enough to call a provider or set a sandbox env var.
//
// Each value is bound to where it is stored (the "context", passed as GCM additional data), so a
// ciphertext copied into another user's row or another secret's row fails to decrypt instead of leaking.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";
const IV_BYTES = 12; // the GCM standard nonce size

export class SecretsKeyMissing extends Error {
  constructor() {
    super("SECRETS_MASTER_KEY is not set: generate one with `openssl rand -base64 32` and add it to .env");
  }
}

/** The master key, or null when it isn't configured (features that need it say so). */
export function masterKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const raw = env.SECRETS_MASTER_KEY?.trim();
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("SECRETS_MASTER_KEY must be 32 bytes, base64 encoded (openssl rand -base64 32)");
  return key;
}

function requireKey(env: NodeJS.ProcessEnv): Buffer {
  const key = masterKey(env);
  if (!key) throw new SecretsKeyMissing();
  return key;
}

/** Encrypts `plain` for storage under `context` (e.g. "llmkey:<userId>:groq"). A fresh random IV every time. */
export function encryptSecret(plain: string, context: string, env: NodeJS.ProcessEnv = process.env): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", requireKey(env), iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(":");
}

/** Decrypts a value from encryptSecret. Throws on a wrong key, a wrong context or any tampering. */
export function decryptSecret(stored: string, context: string, env: NodeJS.ProcessEnv = process.env): string {
  const [version, iv, tag, data] = stored.split(":");
  if (version !== VERSION || !iv || !tag || data === undefined) throw new Error("unreadable secret (unknown format)");
  const decipher = createDecipheriv("aes-256-gcm", requireKey(env), Buffer.from(iv, "base64"));
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

/** What the UI may show of a secret: its last 4 characters. */
export const lastFour = (plain: string) => plain.slice(-4);
