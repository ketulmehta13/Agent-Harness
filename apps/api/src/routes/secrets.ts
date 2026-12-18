import { masterKey, saveSecret } from "@harness/db";
import { RESERVED_SECRET_NAMES, SECRET_MAX_CHARS, SECRET_NAME } from "@harness/shared";
import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../lib/deps.js";
import { HttpError, notFound } from "../lib/http.js";
import { userId } from "../lib/middleware.js";
import { need, workspaceId } from "../lib/workspace.js";
import { audit } from "../lib/audit.js";

const Name = z
  .string()
  .regex(SECRET_NAME, "use UPPER_SNAKE_CASE: a capital letter, then capitals, digits or _ (max 64)")
  .refine((n) => !RESERVED_SECRET_NAMES.has(n), "this name is reserved by the sandbox");
// Under 4 characters the output scrubber can't safely mask the value, so it isn't worth storing as a secret.
const Value = z.object({ value: z.string().min(4, "at least 4 characters").max(SECRET_MAX_CHARS) });

/**
 * Workspace secrets. Write-only: every response carries names and dates, never a value or ciphertext
 * (rule 4). Anyone in the workspace sees the names (so they know what a tool can use); only owners change them.
 */
export function secretRoutes({ db }: AppDeps): Router {
  const r = Router();

  r.get("/", async (_req, res) => {
    const secrets = await db.secret.findMany({
      where: { workspaceId: workspaceId(res) },
      select: { name: true, createdAt: true, updatedAt: true },
      orderBy: { name: "asc" },
    });
    res.json({ secrets, available: masterKey() !== null });
  });

  r.put("/:name", async (req, res) => {
    need(res, "owner");
    if (!masterKey()) throw new HttpError(503, "Workspace secrets need SECRETS_MASTER_KEY on this server");
    const name = Name.parse(req.params.name);
    const { value } = Value.parse(req.body);
    const secret = await saveSecret(db, workspaceId(res), name, value, userId(res));
    // Name only: the value never goes in the audit log either.
    await audit(db, res, { action: "secret.set", targetType: "secret", targetId: name, meta: { replaced: secret.updatedAt > secret.createdAt } });
    res.json({ secret });
  });

  r.delete("/:name", async (req, res) => {
    need(res, "owner");
    const { count } = await db.secret.deleteMany({ where: { workspaceId: workspaceId(res), name: req.params.name } });
    if (!count) throw notFound("secret");
    await audit(db, res, { action: "secret.delete", targetType: "secret", targetId: req.params.name! });
    res.json({ ok: true });
  });
  return r;
}
