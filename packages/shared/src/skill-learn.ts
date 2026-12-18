// Learning by demonstration (feature 21): turn a successful run into a skill draft, and find the skills that
// fit a new task. Both are plain functions (no LLM): the draft is built from what the run actually did, and the
// user reviews it before it is saved, so nothing the run read (web pages, files) becomes an instruction unseen.
import { credentialLike } from "@harness/shared/marketplace"; // package self-import (see marketplace.ts)
import { SKILL_DESCRIPTION_MAX_CHARS, SKILL_MAX_CHARS } from "@harness/shared/memory";

export type SkillRef = { name: string; description: string };
/** A Step row as the API and worker read it. */
export type StepLike = { kind: string; name: string | null; input: unknown; output: unknown };
export type SkillDraft = { name: string; description: string; body: string };

const STOP = new Set(
  "the and for with that this from into then than them they their there what when where which while will would your you are was were has have had not but can all any its our out use using via per each also just only some more most make sure please about after before over under".split(
    " ",
  ),
);

/** Lowercase content words, crude plural folding, so "repos" matches "repo". */
export function terms(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (w.length < 3 || STOP.has(w) || /^\d+$/.test(w)) continue;
    out.add(w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
  }
  return out;
}

/**
 * Skills whose name + description share enough words with the task, best first.
 * Two shared words, or half of a short skill's words, count as a match: one common word ("python") alone is noise.
 */
export function matchSkills<T extends SkillRef>(task: string, skills: T[], limit = 3): T[] {
  const want = terms(task);
  if (!want.size) return [];
  return skills
    .map((s) => {
      const have = terms(`${s.name.replace(/[-_]/g, " ")} ${s.description}`);
      const overlap = [...have].filter((t) => want.has(t)).length;
      return { s, overlap, ok: overlap >= 2 || (overlap >= 1 && have.size <= 2) };
    })
    .filter((x) => x.ok)
    .sort((a, b) => b.overlap - a.overlap || a.s.name.localeCompare(b.s.name))
    .slice(0, limit)
    .map((x) => x.s);
}

/** Tools that are bookkeeping, not part of how the task was done. */
const SKIP_TOOLS = new Set(["get_tool_details", "read_skill", "remember", "recall", "list_secrets", "send_to_user", "spawn_helper"]);
/** Commands whose success is evidence the result works: they become the checks. */
const CHECK_CMD = /\b(test|tests|pytest|unittest|jest|vitest|mocha|lint|eslint|ruff|mypy|tsc|check|verify|build|diff|curl\s+-[a-z]*f)\b/i;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** What a tool call did, in one line: the command, path or argument that matters. */
function describeCall(name: string, args: Record<string, unknown>): string {
  const pick = (k: string) => (typeof args[k] === "string" ? oneLine(args[k]) : undefined);
  const cmd = pick("command");
  if (cmd) return `Run \`${clip(cmd, 200)}\``;
  const path = pick("path");
  if (name === "write_file" && path) return `Write \`${clip(path, 120)}\``;
  if (name === "read_file" && path) return `Read \`${clip(path, 120)}\``;
  const msg = pick("message");
  if (name === "git_commit" && msg) return `Commit: "${clip(msg, 120)}"`;
  const first = Object.entries(args).find(([, v]) => typeof v === "string" || typeof v === "number");
  return first ? `\`${name}\` (${first[0]}: ${clip(oneLine(String(first[1])), 120)})` : `\`${name}\``;
}

function callOf(step: StepLike): { name: string; args: Record<string, unknown>; failed: boolean } | null {
  if (step.kind !== "tool" || !step.name || SKIP_TOOLS.has(step.name)) return null;
  const input = (step.input ?? {}) as { input?: unknown };
  const args = input.input && typeof input.input === "object" ? (input.input as Record<string, unknown>) : {};
  const out = (step.output ?? {}) as { isError?: unknown; output?: unknown };
  // A bash call that ran but exited non-zero is a failed attempt too, not a step to repeat.
  const exit = typeof out.output === "string" ? /exit code: (\d+)/.exec(out.output)?.[1] : undefined;
  return { name: step.name, args, failed: out.isError === true || (exit !== undefined && exit !== "0") };
}

/** A skill name from the task: lowercase words joined by "-", within SKILL_NAME. */
export function skillNameFor(task: string): string {
  const words = [...terms(task)].slice(0, 5);
  const name = (words.length ? words.join("-") : "learned-skill").replace(/[^a-z0-9_-]/g, "").slice(0, 60).replace(/-+$/, "");
  return /^[a-z0-9]/.test(name) ? name : `skill-${name}`.slice(0, 60);
}

/** Drops any line that looks like it holds a credential: a draft must never carry one into every later run. */
function withoutCredentials(text: string): string {
  return text
    .split("\n")
    .filter((l) => !credentialLike(l))
    .join("\n");
}

/**
 * A markdown skill (goal, steps, checks) from a successful run. Steps are the tool calls that worked, in order,
 * repeats collapsed; failed attempts are left out (they are what not to do again). Checks are the verifying
 * commands that passed, plus what the final answer had to cover.
 */
export function draftSkill(run: { task: string; finalText: string | null }, steps: StepLike[]): SkillDraft {
  const lines: string[] = [];
  const checks: string[] = [];
  let failedAttempts = 0;
  for (const s of steps) {
    const c = callOf(s);
    if (!c) continue;
    if (c.failed) {
      failedAttempts++;
      continue;
    }
    const line = describeCall(c.name, c.args);
    if (lines.at(-1) !== line) lines.push(line);
    const cmd = typeof c.args.command === "string" ? c.args.command : "";
    if (cmd && CHECK_CMD.test(cmd)) checks.push(`\`${clip(oneLine(cmd), 200)}\` succeeds`);
  }
  const shown = lines.slice(0, 25);
  const goal = clip(run.task.trim(), 2_000);
  const answer = run.finalText ? clip(oneLine(run.finalText), 400) : "";

  const body = withoutCredentials(
    [
      `# Goal`,
      goal,
      ``,
      `## Steps`,
      ...(shown.length ? shown.map((l, i) => `${i + 1}. ${l}`) : ["1. (The run answered without tools: reason it through the same way.)"]),
      ...(lines.length > shown.length ? [`(${lines.length - shown.length} more similar steps.)`] : []),
      ...(failedAttempts ? [``, `Note: the run had ${failedAttempts} failed attempt(s) before these steps worked; follow the steps above rather than retrying variations.`] : []),
      ``,
      `## Checks`,
      ...(checks.length ? [...new Set(checks)].slice(0, 8).map((c) => `- ${c}`) : ["- Re-run the key command and confirm it exits 0."]),
      ...(answer ? [`- The answer reports the outcome, like the original run did: "${answer}"`] : []),
      ``,
      `Adapt paths, URLs and names to the new task; the steps are what worked last time, not a script to copy blindly.`,
    ].join("\n"),
  );

  const description = clip(`Learned from a run: ${oneLine(run.task)}`, SKILL_DESCRIPTION_MAX_CHARS);
  return { name: skillNameFor(run.task), description: withoutCredentials(description) || "Learned from a run", body: clip(body, SKILL_MAX_CHARS) };
}
