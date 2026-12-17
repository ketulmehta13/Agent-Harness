// No AI attribution in anything agents commit or push (owner's git rule). The system prompt asks;
// this enforces it, so the model can't get around it: git_commit cleans its message, a commit-msg
// hook installed in every sandbox cleans commits made from bash, and git_push refuses to publish a
// commit that still carries one (e.g. made with --no-verify, which skips hooks).

/** Lines that are AI credits: trailers, "Generated with/by …" footers and robot-emoji credits. */
const ATTRIBUTION_LINE = [
  /^\s*co-authored-by\s*:/i,
  /^\s*claude-session\s*:/i,
  /^\s*(🤖\s*)?generated (with|by)\b/i,
  /^\s*🤖/,
];

const isAttribution = (line: string) => ATTRIBUTION_LINE.some((re) => re.test(line));

export function hasAttribution(message: string): boolean {
  return message.split(/\r?\n/).some(isAttribution);
}

/** Removes attribution lines, then the blank lines they leave at the end. The rest is kept verbatim. */
export function stripAttribution(message: string): string {
  const lines = message.split(/\r?\n/).filter((l) => !isAttribution(l));
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  return lines.join("\n");
}

/**
 * The same rule as a git commit-msg hook (POSIX sh + grep + awk), for commits the agent makes from bash.
 * $1 is the message file; it's rewritten in place. Keep the patterns in step with ATTRIBUTION_LINE.
 */
export const COMMIT_MSG_HOOK = `#!/bin/sh
# Installed by the agent harness: removes AI attribution lines from every commit message.
f="$1"
grep -viE '^[[:space:]]*(co-authored-by[[:space:]]*:|claude-session[[:space:]]*:)|^[[:space:]]*(🤖[[:space:]]*)?generated (with|by)([^[:alnum:]_]|$)|^[[:space:]]*🤖' "$f" > "$f.harness" || true
awk '{ l[NR] = $0 } END { n = NR; while (n > 0 && l[n] ~ /^[[:space:]]*$/) n--; for (i = 1; i <= n; i++) print l[i] }' "$f.harness" > "$f"
rm -f "$f.harness"
`;

/** Where the hook lives in the sandbox; git is pointed at it with core.hooksPath. */
export const HOOKS_DIR = "/tmp/harness-git-hooks";
