import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { wrapUntrusted } from "@harness/worker";

/**
 * Checks X-Hub-Signature-256 ("sha256=<hex HMAC of the raw body>"). It must be computed over the
 * exact bytes GitHub sent, which is why this route reads the raw body instead of parsed JSON.
 */
export function verifyGithubSignature(secret: string, rawBody: Buffer, header: string | undefined): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const given = Buffer.from(header.slice("sha256=".length), "hex");
  // Length check first: timingSafeEqual throws on different lengths.
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Secret rotation: during the switch GitHub may still sign with the old secret (deliveries queued
 * or retried from before the change), so both are accepted. Returns which one matched, or null.
 * Once GITHUB_WEBHOOK_SECRET_PREVIOUS is removed, only the current secret is accepted.
 */
export function matchGithubSecret(secrets: { current: string; previous?: string | undefined }, rawBody: Buffer, header: string | undefined): "current" | "previous" | null {
  if (verifyGithubSignature(secrets.current, rawBody, header)) return "current";
  if (secrets.previous && verifyGithubSignature(secrets.previous, rawBody, header)) return "previous";
  return null;
}

const IssueOpened = z.object({
  action: z.literal("opened"),
  issue: z.object({
    number: z.number(),
    title: z.string(),
    body: z.string().nullable(),
    html_url: z.string(),
    user: z.object({ login: z.string() }).nullable(),
    labels: z.array(z.object({ name: z.string() })).default([]),
  }),
  repository: z.object({ full_name: z.string() }),
});

const MAX_BODY_CHARS = 8_000;

/**
 * The run task for an `issues` event, or null when the event shouldn't start a run.
 * Everything from the payload is attacker-controllable (anyone can open an issue), so it goes in
 * wrapped as untrusted content; the instructions around it are fixed text (harness rule 5).
 */
export function issueTask(event: string, payload: unknown): string | null {
  if (event !== "issues") return null;
  const parsed = IssueOpened.safeParse(payload);
  if (!parsed.success) return null;
  const { issue, repository } = parsed.data;
  const body = issue.body ?? "";
  const data = {
    repository: repository.full_name,
    number: issue.number,
    url: issue.html_url,
    author: issue.user?.login ?? null,
    labels: issue.labels.map((l) => l.name),
    title: issue.title,
    body: body.length > MAX_BODY_CHARS ? `${body.slice(0, MAX_BODY_CHARS)}\n[truncated]` : body,
  };
  return [
    "A new GitHub issue was opened. Triage it: summarize the problem in two or three sentences, classify it as bug, feature request, question or other, and suggest concrete next steps.",
    "You cannot reach GitHub from the sandbox: work only from the issue data below. If useful, write your triage to /workspace/triage.md, then give it as your final answer.",
    wrapUntrusted("github:issues", JSON.stringify(data, null, 2)),
  ].join("\n\n");
}
