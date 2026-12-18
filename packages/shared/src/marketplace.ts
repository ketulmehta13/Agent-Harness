// Marketplace (feature 20): what a published agent or template contains, and the checks before publishing.
// A snapshot is an allow-list of config fields: ids, owners, workspaces, git identity, secrets, memory and
// connectors are never copied into it, so nothing private can ride along with a listing.
import { z } from "zod";
import { TemplateAgentSchema, TemplateFieldSchema } from "@harness/shared/template"; // package self-import: Turbopack cannot map a ".js" sibling to ".ts"

export const LISTING_KINDS = ["agent", "template"] as const;
export type ListingKind = (typeof LISTING_KINDS)[number];

/** x.y.z, each part up to 4 digits. */
export const LISTING_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** Negative when a < b, 0 when equal, positive when a > b (numeric per part: 1.10.0 > 1.9.0). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** The next patch version, as a default for the publish form. */
export function nextVersion(v: string | null): string {
  if (!v || !LISTING_VERSION.test(v)) return "1.0.0";
  const [a, b, c] = v.split(".").map(Number);
  return `${a}.${b}.${(c ?? 0) + 1}`;
}

export const AgentSnapshotSchema = z.object({
  name: z.string().min(1).max(80),
  systemPrompt: z.string().max(20_000),
  model: z.string().max(100).nullable(),
  tools: z.array(z.string().max(100)).max(100),
  maxSteps: z.number().int().min(1).max(200),
  allowOut: z.array(z.string().max(253)).max(100),
});
export type AgentSnapshot = z.infer<typeof AgentSnapshotSchema>;

export const TemplateSnapshotSchema = z.object({
  title: z.string().min(1).max(120),
  description: z.string().max(2_000),
  category: z.string().max(60),
  icon: z.string().max(60),
  prompt: z.string().min(1).max(20_000),
  fields: z.array(TemplateFieldSchema).max(20),
  agent: TemplateAgentSchema,
});
export type TemplateSnapshot = z.infer<typeof TemplateSnapshotSchema>;

// Shapes of common API keys and private keys. A listing is public, so text that looks like one is refused
// even when it isn't a saved secret (someone pasted a token into a system prompt).
const CREDENTIAL_PATTERNS: [string, RegExp][] = [
  ["an Anthropic or OpenAI key", /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/],
  ["a Groq key", /\bgsk_[A-Za-z0-9]{20,}/],
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/],
  ["a Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["an AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

/** What kind of credential the text seems to contain, or null. */
export function credentialLike(text: string): string | null {
  for (const [label, re] of CREDENTIAL_PATTERNS) if (re.test(text)) return label;
  return null;
}
