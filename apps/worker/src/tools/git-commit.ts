import { z } from "zod";
import { stripAttribution } from "../lib/attribution.js";
import { wrapUntrusted } from "../lib/untrusted.js";
import type { Tool } from "./types.js";

const COMMIT_TIMEOUT_MS = 60_000;

const schema = z.strictObject({
  repoPath: z
    .string()
    .min(1)
    .refine((v) => !v.startsWith("-"), 'repoPath must not start with "-"')
    .describe("Path of the git repository in the sandbox."),
  message: z.string().min(1).describe("Commit message: a conventional-commit summary line, optionally a blank line and a body."),
  addAll: z.boolean().default(false).describe("Stage every change first (git add -A). Default false: commit what is staged."),
});

/**
 * Commits with a cleaned message: AI attribution lines (Co-Authored-By, "Generated with …") are removed
 * here, before git runs, whatever the model wrote. The author is the git identity the harness set up for
 * this agent's sandbox (user.name / user.email from the agent's config), never one the model picks.
 */
export const gitCommitTool: Tool<z.input<typeof schema>> = {
  name: "git_commit",
  description:
    "Create a git commit in a repository in the sandbox. Use this for every commit (not `git commit` in bash). " +
    "Write a plain conventional-commit message (feat:, fix:, docs:, test:, refactor:, chore:) with a short summary. " +
    "Never add Co-Authored-By, AI attribution, trailers or footers; they are removed anyway.",
  schema,
  risk: "review",
  async execute(sbx, input, ctx) {
    const { repoPath, message, addAll } = schema.parse(input);
    const clean = stripAttribution(message);
    if (!clean.trim()) throw new Error("The commit message is empty once attribution lines are removed. Write a real summary.");
    // The message travels as base64, so no character in it can break out of the shell command.
    const b64 = Buffer.from(clean, "utf8").toString("base64");
    const cmd = `cd ${shellQuote(repoPath)} && ${addAll ? "git add -A && " : ""}printf %s ${shellQuote(b64)} | base64 -d | git commit -F - 2>&1`;
    const r = await sbx.exec(cmd, { timeoutMs: COMMIT_TIMEOUT_MS, ...(ctx.onStdout ? { onStdout: ctx.onStdout } : {}) });
    return wrapUntrusted("git_commit", `exit code: ${r.exitCode}\n${r.stdout}${r.stderr}`);
  },
};

function shellQuote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}
