// Workspace secrets (feature 17): names and output scrubbing, shared by the API, the worker and the dashboard.

/** Env var style: starts with a letter, then letters, digits or underscores; upper case. */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
export const SECRET_MAX_CHARS = 10_000;
/** Names the sandbox relies on: a secret can't replace them for a command. */
export const RESERVED_SECRET_NAMES = new Set(["PATH", "HOME", "PWD", "SHELL", "USER", "HOSTNAME", "LD_PRELOAD", "LD_LIBRARY_PATH"]);

/**
 * Replaces every secret value in `text` with "[secret NAME]". Applied to tool output before it reaches the
 * model, run events, Step rows or logs. Longest values first, so a value containing another is replaced whole.
 * Best effort: it catches a value printed as is, not one the command transformed (base64, reversed).
 */
export function scrubSecrets(text: string, secrets: Record<string, string>): string {
  const entries = Object.entries(secrets)
    // Very short values would blank out ordinary text; the API refuses them anyway (min 4 chars).
    .filter(([, v]) => v.length >= 4)
    .sort((a, b) => b[1].length - a[1].length);
  let out = text;
  for (const [name, value] of entries) out = out.split(value).join(`[secret ${name}]`);
  return out;
}
