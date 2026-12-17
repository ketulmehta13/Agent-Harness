import { z } from "zod";
import { hasAttribution } from "../lib/attribution.js";
import { wrapUntrusted } from "../lib/untrusted.js";
import type { Tool } from "./types.js";

const PUSH_TIMEOUT_MS = 60_000;

// A leading "-" would turn a value into a git option (e.g. --receive-pack=...), so it's rejected.
const noOption = (what: string) =>
  z
    .string()
    .min(1)
    .refine((v) => !v.startsWith("-"), `${what} must not start with "-"`);

const schema = z.strictObject({
  repoPath: noOption("repoPath").describe("Path of the local git repository to push from."),
  remote: noOption("remote").describe('Remote name (e.g. "origin") or a path/URL to push to.'),
  branch: noOption("branch")
    .refine((v) => /^[A-Za-z0-9._/-]+$/.test(v), "branch has invalid characters")
    .describe("Branch to push."),
});

/**
 * Irreversible: a push publishes commits to someone else's copy. The harness pauses the run and asks a
 * human before this runs (Phase 4). In dev the sandbox has no network, so only local remotes work.
 */
export const gitPushTool: Tool<z.infer<typeof schema>> = {
  name: "git_push",
  description:
    "Push a branch from a git repository in the sandbox to a remote. " +
    "Always use this tool for pushes (never `git push` in bash). " +
    "It needs human approval first: the run pauses until someone approves. " +
    "If the result says it was not approved, do not retry or work around it.",
  schema,
  risk: "irreversible",
  async execute(sbx, { repoPath, remote, branch }, ctx) {
    // Last line of defense for the no-attribution rule: a commit made with --no-verify skips the
    // commit-msg hook, so check every commit this push would publish (those on no remote ref yet).
    const log = await sbx.exec(`git -C ${shellQuote(repoPath)} log --format=%h%x1f%B%x1e ${shellQuote(branch)} --not --remotes 2>/dev/null`, {
      timeoutMs: PUSH_TIMEOUT_MS,
    });
    const tainted = log.stdout
      .split("\x1e")
      .map((c) => c.trim().split("\x1f"))
      .filter(([hash, body]) => hash && body !== undefined && hasAttribution(body))
      .map(([hash]) => hash);
    if (tainted.length) {
      throw new Error(
        `Not pushed: commit(s) ${tainted.join(", ")} contain AI attribution (Co-Authored-By / "Generated with" lines). ` +
          "Reword them without it (e.g. `git commit --amend` for the last one) and push again.",
      );
    }
    const cmd = `git -C ${shellQuote(repoPath)} push ${shellQuote(remote)} ${shellQuote(branch)} 2>&1`;
    const r = await sbx.exec(cmd, {
      timeoutMs: PUSH_TIMEOUT_MS,
      ...(ctx.onStdout ? { onStdout: ctx.onStdout } : {}),
    });
    return wrapUntrusted("git_push", `exit code: ${r.exitCode}\n${r.stdout}${r.stderr}`);
  },
};

/** POSIX single-quote: the value is passed as one literal word, whatever it contains. */
function shellQuote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}
