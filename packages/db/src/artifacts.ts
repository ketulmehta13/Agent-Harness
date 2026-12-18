// Artifact bytes on the server's disk. The Artifact table holds the metadata; this holds the files.
// The API and the worker must see the same directory (same machine, or a shared volume in Docker).
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// <repo>/.data/artifacts: this file is <repo>/packages/db/src/artifacts.ts. Gitignored.
const DEFAULT_DIR = fileURLToPath(new URL("../../../.data/artifacts", import.meta.url));

export const artifactsDir = (env: NodeJS.ProcessEnv = process.env) => path.resolve(env.ARTIFACTS_DIR || DEFAULT_DIR);

export const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** Storage keys are built from ids we generate, never from user file names: `<scope>/<id>`. */
export function artifactPath(key: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!/^[\w-]+(\/[\w-]+)*$/.test(key)) throw new Error(`bad storage key: ${key}`);
  return path.join(artifactsDir(env), ...key.split("/"));
}

/** Write via a temp file + rename, so a reader never sees half a file and a retry just overwrites. */
export async function saveArtifactFile(key: string, data: Buffer, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const file = artifactPath(key, env);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}

export const readArtifactFile = (key: string, env: NodeJS.ProcessEnv = process.env) => readFile(artifactPath(key, env));

export const deleteArtifactFile = (key: string, env: NodeJS.ProcessEnv = process.env) => rm(artifactPath(key, env), { force: true });
