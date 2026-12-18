// Memory storage (Postgres) and skills (built-in files + the user's own rows). Activity-side only: does I/O.
import { listSkillsFor, prisma, readSkillFor } from "@harness/db";
import type { EventView, FactView, MemorySnapshot, SkillInfo } from "../core/memory.js";

const RECALL_EVENTS = 5;

export async function loadFacts(userId: string): Promise<FactView[]> {
  return prisma.memoryFact.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { id: true, text: true } });
}

/**
 * Log events most relevant to `query`, newer first among equals. Full-text rank (Postgres
 * ts_rank over the generated tsvector) is multiplied by a recency decay (half-life ~30 days),
 * so an old perfect match can lose to a recent good one. With no match, the newest events.
 */
export async function recallEvents(userId: string, query: string, limit = RECALL_EVENTS): Promise<EventView[]> {
  const terms = tsQueryTerms(query);
  const rows = terms
    ? await prisma.$queryRaw<{ text: string; occurredAt: Date }[]>`
        SELECT "text", "occurredAt" FROM "MemoryEvent"
        WHERE "userId" = ${userId} AND "search" @@ to_tsquery('simple', ${terms})
        ORDER BY ts_rank("search", to_tsquery('simple', ${terms}))
                 * exp(-extract(epoch FROM (now() - "occurredAt")) / (86400 * 43)) DESC
        LIMIT ${limit}`
    : [];
  const recent =
    rows.length > 0
      ? rows
      : await prisma.memoryEvent.findMany({ where: { userId }, orderBy: { occurredAt: "desc" }, take: limit, select: { text: true, occurredAt: true } });
  return recent.map((r) => ({ text: r.text, occurredAt: r.occurredAt.toISOString() }));
}

export async function loadMemory(userId: string, query: string): Promise<MemorySnapshot> {
  const [facts, events] = await Promise.all([loadFacts(userId), recallEvents(userId, query)]);
  return { facts, events };
}

/**
 * OR of the query's words, as a tsquery string. Words are reduced to letters/digits, so user text
 * can't inject tsquery syntax (it's also passed as a bind parameter, never interpolated into SQL).
 */
export function tsQueryTerms(query: string): string | undefined {
  const words = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))].slice(0, 30);
  return words.length > 0 ? words.join(" | ") : undefined;
}

// --- Skills: built-in markdown files plus the user's own (UserSkill), see @harness/db skills.ts. ---

export async function listSkills(userId?: string): Promise<SkillInfo[]> {
  return (await listSkillsFor(prisma, userId)).map(({ name, description }) => ({ name, description }));
}

export async function readSkill(name: string, userId?: string): Promise<string | undefined> {
  return readSkillFor(prisma, name, userId);
}
