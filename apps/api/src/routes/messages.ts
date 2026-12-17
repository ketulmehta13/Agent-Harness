import { Router } from "express";
import { z } from "zod";
import type { AppDeps } from "../lib/deps.js";
import { userId } from "../lib/middleware.js";

const ListMessages = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().min(1).optional(),
});

/**
 * GET /messages: the inbox. Every send_to_user message across all of my runs, newest first, with
 * the run it came from. Scheduled routines have nobody watching their run page, so this is where
 * their one message lands.
 */
export function messageRoutes({ db }: AppDeps): Router {
  const r = Router();

  r.get("/", async (req, res) => {
    const q = ListMessages.parse(req.query);
    const rows = await db.userMessage.findMany({
      where: { run: { userId: userId(res) } },
      // id breaks createdAt ties, so cursor pages never skip or repeat a message.
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: {
        id: true,
        text: true,
        createdAt: true,
        run: { select: { id: true, task: true, source: true, status: true } },
      },
    });
    const items = rows.slice(0, q.limit);
    res.json({ items, nextCursor: rows.length > q.limit ? items.at(-1)!.id : null });
  });

  return r;
}
