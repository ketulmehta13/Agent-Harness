// Files in and out of a run's sandbox. Bytes move as base64 through exec/writeFile, which carry text
// only; that keeps binary files (xlsx, png) intact on both Docker and E2B.
import { createHash } from "node:crypto";
import { prisma, readArtifactFile, saveArtifactFile, sha256 } from "@harness/db";
import { INPUTS_DIR, OUTPUT_LIMITS, OUTPUTS_DIR, safeFileName } from "@harness/shared";
import { sandboxFor, withHeartbeat } from "./context.js";

const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** Copies the run's uploaded files to ./inputs/. Idempotent: a retry rewrites the same files. */
export async function stageInputs(input: { runId: string; sandboxId: string }): Promise<{ staged: string[] }> {
  const files = await prisma.artifact.findMany({ where: { runId: input.runId, kind: "input" }, orderBy: { name: "asc" } });
  if (!files.length) return { staged: [] };
  const sbx = await sandboxFor(input.sandboxId);
  return withHeartbeat(async () => {
    for (const f of files) {
      const target = `${INPUTS_DIR}/${f.name}`;
      const tmp = `${target}.b64`;
      await sbx.writeFile(tmp, (await readArtifactFile(f.storageKey)).toString("base64"));
      const r = await sbx.exec(`base64 -d ${q(tmp)} > ${q(target)} && rm -f ${q(tmp)}`, { timeoutMs: 60_000 });
      if (r.exitCode !== 0) throw new Error(`copying ${f.name} into the sandbox failed: ${r.stderr.slice(0, 300)}`);
    }
    return { staged: files.map((f) => f.name) };
  });
}

export type CollectResult = { saved: string[]; skipped: { name: string; reason: string }[] };

/** "a/b.csv" is fine; hidden files, odd characters or deep folders are not. */
function outputName(path: string): string | null {
  const parts = path.split("/");
  if (parts.length > 3 || parts.some((p) => safeFileName(p) !== p)) return null;
  return path;
}

/** Lists ./outputs/ as "size<TAB>path" lines; regular files only (a symlink is not copied). */
export function parseListing(stdout: string): { size: number; path: string }[] {
  return stdout
    .split("\n")
    .map((line) => line.match(/^(\d+)\t(.+)$/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => ({ size: Number(m[1]), path: m[2]! }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Saves the files in ./outputs/ as run artifacts, within OUTPUT_LIMITS. Unchanged files (same hash) are
 * left alone, so running it at every thread turn and again at the end is cheap and idempotent.
 */
export async function collectOutputs(input: { runId: string; userId: string; sandboxId: string }): Promise<CollectResult> {
  const sbx = await sandboxFor(input.sandboxId);
  return withHeartbeat(async () => {
    const ls = await sbx.exec(`[ -d ${OUTPUTS_DIR} ] || exit 0; cd ${OUTPUTS_DIR} && find . -type f -printf '%s\\t%P\\n' | head -n 500`, { timeoutMs: 30_000 });
    const result: CollectResult = { saved: [], skipped: [] };
    let count = 0;
    let total = 0;
    for (const f of parseListing(ls.stdout)) {
      const name = outputName(f.path);
      const skip = !name
        ? "unsupported file name"
        : count >= OUTPUT_LIMITS.maxFiles
          ? `more than ${OUTPUT_LIMITS.maxFiles} files`
          : f.size > OUTPUT_LIMITS.maxBytes
            ? `larger than ${OUTPUT_LIMITS.maxBytes / 1024 / 1024} MB`
            : total + f.size > OUTPUT_LIMITS.maxTotalBytes
              ? `over the ${OUTPUT_LIMITS.maxTotalBytes / 1024 / 1024} MB total`
              : null;
      if (skip || !name) {
        result.skipped.push({ name: f.path, reason: skip ?? "unsupported file name" });
        continue;
      }
      count++;
      total += f.size;
      const r = await sbx.exec(`base64 -w0 -- ${q(`${OUTPUTS_DIR}/${name}`)}`, { timeoutMs: 60_000 });
      if (r.exitCode !== 0) {
        result.skipped.push({ name, reason: "couldn't be read" });
        continue;
      }
      const data = Buffer.from(r.stdout.trim(), "base64");
      const hash = sha256(data);
      const where = { runId_kind_name: { runId: input.runId, kind: "output", name } };
      const existing = await prisma.artifact.findUnique({ where });
      if (existing?.sha256 === hash) continue;
      // Deterministic key: a retried activity overwrites the same file instead of leaving a stray copy.
      const storageKey = existing?.storageKey ?? `runs/${input.runId}/out-${createHash("sha256").update(name).digest("hex").slice(0, 32)}`;
      await saveArtifactFile(storageKey, data);
      await prisma.artifact.upsert({
        where,
        create: { userId: input.userId, runId: input.runId, kind: "output", name, size: data.length, sha256: hash, storageKey },
        update: { size: data.length, sha256: hash },
      });
      result.saved.push(name);
    }
    return result;
  });
}
