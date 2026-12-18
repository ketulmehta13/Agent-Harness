import { ensurePersonalWorkspace } from "@harness/db";
import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../lib/deps.js";
import { conflict, HttpError } from "../lib/http.js";
import { hashPassword, verifyPassword } from "../lib/password.js";

const Credentials = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(8, "password must be at least 8 characters").max(200),
});

// Compared against when the email is unknown, so "no such user" and "wrong password" take the same time.
const DUMMY_HASH = hashPassword("not-a-real-password");

export function authRoutes({ db, tokens }: AppDeps): Router {
  const r = Router();

  r.post("/register", async (req, res) => {
    const { email, password } = Credentials.parse(req.body);
    if (await db.user.findUnique({ where: { email } })) throw conflict("email already registered");
    const user = await db.user.create({ data: { email, passwordHash: await hashPassword(password) } });
    await ensurePersonalWorkspace(db, user.id);
    res.status(201).json({ token: await tokens.sign(user.id), user: { id: user.id, email: user.email } });
  });

  r.post("/login", async (req, res) => {
    const { email, password } = Credentials.parse(req.body);
    const user = await db.user.findUnique({ where: { email } });
    const ok = await verifyPassword(password, user?.passwordHash ?? (await DUMMY_HASH));
    // One message for both cases: don't reveal which emails have accounts.
    if (!user || !ok) throw new HttpError(401, "invalid email or password");
    res.json({ token: await tokens.sign(user.id), user: { id: user.id, email: user.email } });
  });

  return r;
}
