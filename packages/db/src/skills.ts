// Skills = markdown playbooks the agent loads with read_skill. Two sources:
// - built-in: <repo>/skills/*.md (or SKILLS_DIR), shipped with the code, read-only;
// - the user's own: UserSkill rows, edited on /memory. A user skill with a built-in's name replaces it
//   for that user only.
// Shared by the worker (prompt + read_skill) and the API (/memory), so both see the same list.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PrismaClient } from "@prisma/client";

// This file is <repo>/packages/db/src/skills.ts.
const DEFAULT_DIR = fileURLToPath(new URL("../../../skills", import.meta.url));
const NAME = /^[a-z0-9][a-z0-9_-]*$/i;

export const skillsDir = (env: NodeJS.ProcessEnv = process.env) => path.resolve(env.SKILLS_DIR || DEFAULT_DIR);

export type SkillEntry = { name: string; description: string; source: "builtin" | "user" };

/** Built-in skills, name order. The description is the first non-heading line of the file. */
export async function builtinSkills(env: NodeJS.ProcessEnv = process.env): Promise<(SkillEntry & { body: string })[]> {
  let files: string[];
  try {
    files = (await readdir(skillsDir(env))).filter((f) => f.endsWith(".md")).sort();
  } catch {
    return [];
  }
  return Promise.all(
    files.map(async (f) => {
      const body = await readFile(path.join(skillsDir(env), f), "utf8");
      const description = body.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "";
      return { name: f.replace(/\.md$/, ""), description: description.slice(0, 200), source: "builtin" as const, body };
    }),
  );
}

/** Built-ins plus the user's own skills (which win on a name clash), name order. */
export async function listSkillsFor(db: PrismaClient, userId: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<SkillEntry[]> {
  const own = userId ? await db.userSkill.findMany({ where: { userId }, select: { name: true, description: true } }) : [];
  const mine = new Set(own.map((s) => s.name));
  const builtin = (await builtinSkills(env)).filter((s) => !mine.has(s.name)).map(({ name, description, source }) => ({ name, description, source }));
  return [...builtin, ...own.map((s) => ({ ...s, source: "user" as const }))].sort((a, b) => a.name.localeCompare(b.name));
}

/** A skill's text: the user's own first, then the built-in. Names come from the model: plain names only. */
export async function readSkillFor(db: PrismaClient, name: string, userId: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  if (!NAME.test(name)) return undefined;
  if (userId) {
    const own = await db.userSkill.findUnique({ where: { userId_name: { userId, name } }, select: { body: true } });
    if (own) return own.body;
  }
  try {
    return await readFile(path.join(skillsDir(env), `${name}.md`), "utf8");
  } catch {
    return undefined;
  }
}
