// Memory storage (Postgres) and skills (markdown files). Activity-side only: does I/O.
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { prisma } from "@harness/db";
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

// --- Skills: markdown playbooks in <repo>/skills/*.md, first lines "# name" and a description. ---
const SKILLS_DIR = process.env.SKILLS_DIR || fileURLToPath(new URL("../../../../skills/", import.meta.url));

export async function listSkills(): Promise<SkillInfo[]> {
  let files: string[];
  try {
    files = (await readdir(SKILLS_DIR)).filter((f) => f.endsWith(".md")).sort();
  } catch {
    return [];
  }
  return Promise.all(
    files.map(async (f) => {
      const lines = (await readFile(`${SKILLS_DIR}/${f}`, "utf8")).split("\n").map((l) => l.trim());
      const description = lines.find((l) => l && !l.startsWith("#")) ?? "";
      return { name: f.replace(/\.md$/, ""), description: description.slice(0, 200) };
    }),
  );
}

export async function readSkill(name: string): Promise<string | undefined> {
  // Names come from the model: allow only plain file names, never paths.
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) return undefined;
  try {
    return await readFile(`${SKILLS_DIR}/${name}.md`, "utf8");
  } catch {
    return undefined;
  }
}
