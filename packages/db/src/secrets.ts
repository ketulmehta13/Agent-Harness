// Workspace secrets vault (feature 17), on top of crypto.ts. The API writes values and lists names; only the
// worker decrypts, for the one tool call that declared it needs them.
import type { PrismaClient } from "@prisma/client";
import { decryptSecret, encryptSecret } from "./crypto.js";

type Db = Pick<PrismaClient, "secret">;

/** GCM additional data: a ciphertext moved to another workspace's (or name's) row won't decrypt. */
export const secretContext = (workspaceId: string, name: string) => `secret:${workspaceId}:${name}`;

export class MissingSecrets extends Error {
  constructor(readonly names: string[]) {
    super(`not set in this workspace: ${names.join(", ")}. An owner can add them on the workspace page.`);
  }
}

export async function saveSecret(db: Db, workspaceId: string, name: string, value: string, userId: string, env: NodeJS.ProcessEnv = process.env) {
  const ciphertext = encryptSecret(value, secretContext(workspaceId, name), env);
  return db.secret.upsert({
    where: { workspaceId_name: { workspaceId, name } },
    create: { workspaceId, name, ciphertext, createdById: userId },
    update: { ciphertext },
    select: { name: true, createdAt: true, updatedAt: true },
  });
}

export async function secretNames(db: Db, workspaceId: string): Promise<string[]> {
  const rows = await db.secret.findMany({ where: { workspaceId }, select: { name: true }, orderBy: { name: "asc" } });
  return rows.map((r) => r.name);
}

/** Decrypts exactly the named secrets. Throws MissingSecrets (all missing names at once) if any isn't set. */
export async function loadSecrets(db: Db, workspaceId: string, names: string[], env: NodeJS.ProcessEnv = process.env): Promise<Record<string, string>> {
  const wanted = [...new Set(names)];
  if (!wanted.length) return {};
  const rows = await db.secret.findMany({ where: { workspaceId, name: { in: wanted } }, select: { name: true, ciphertext: true } });
  const missing = wanted.filter((n) => !rows.some((r) => r.name === n));
  if (missing.length) throw new MissingSecrets(missing);
  return Object.fromEntries(rows.map((r) => [r.name, decryptSecret(r.ciphertext, secretContext(workspaceId, r.name), env)]));
}
