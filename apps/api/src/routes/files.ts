// Run files: upload inputs before starting a run; list and download a run's inputs and outputs.
// Uploads are a raw body (no multipart parser needed): POST /files?name=data.csv.
import { randomUUID } from "node:crypto";
import express, { Router } from "express";
import { deleteArtifactFile, readArtifactFile, saveArtifactFile, sha256 } from "@harness/db";
import { INPUT_LIMITS, inputFileProblem, safeFileName } from "@harness/shared";
import type { AppDeps } from "../lib/deps.js";
import { HttpError, notFound } from "../lib/http.js";
import { userId } from "../lib/middleware.js";

/** Uploads never attached to a run are dropped after a day. */
const ORPHAN_MS = 24 * 60 * 60 * 1000;

export function fileRoutes({ db }: AppDeps): Router {
  const r = Router();
  // limit + 1: one byte over is still read, so inputFileProblem gives the friendly "larger than" message.
  r.post("/", express.raw({ type: () => true, limit: INPUT_LIMITS.maxBytes + 1 }), async (req, res) => {
    const uid = userId(res);
    const raw = typeof req.query.name === "string" ? req.query.name : "";
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const name = safeFileName(raw);
    const problem = inputFileProblem(raw, data.length);
    if (!name || problem) throw new HttpError(400, problem ?? "bad file name");

    await dropOrphans(db, uid);
    const id = randomUUID();
    const storageKey = `uploads/${id}`;
    await saveArtifactFile(storageKey, data);
    await db.artifact.create({ data: { id, userId: uid, kind: "input", name, size: data.length, sha256: sha256(data), storageKey } });
    res.status(201).json({ id, name, size: data.length });
  });
  return r;
}

/** Mounted at /runs/:id/files. */
export function runFileRoutes({ db }: AppDeps): Router {
  const r = Router({ mergeParams: true });
  // mergeParams: :id comes from the mount path /runs/:id/files, which Express's types can't see.
  const runIdOf = (req: express.Request) => (req.params as Record<string, string>).id!;
  const ownRun = async (runId: string, uid: string) => {
    if (!(await db.run.findFirst({ where: { id: runId, userId: uid }, select: { id: true } }))) throw notFound("run");
  };

  r.get("/", async (req, res) => {
    const runId = runIdOf(req);
    await ownRun(runId, userId(res));
    const items = await db.artifact.findMany({
      where: { runId },
      orderBy: [{ kind: "asc" }, { name: "asc" }],
      select: { id: true, kind: true, name: true, size: true, createdAt: true, updatedAt: true },
    });
    res.json({ items });
  });

  r.get("/:fileId", async (req, res) => {
    const runId = runIdOf(req);
    await ownRun(runId, userId(res));
    const file = await db.artifact.findFirst({ where: { id: req.params.fileId!, runId } });
    if (!file) throw notFound("file");
    let data: Buffer;
    try {
      data = await readArtifactFile(file.storageKey);
    } catch {
      throw new HttpError(410, "the file's contents are no longer on the server");
    }
    // Always a download, never rendered: an agent-written .html or .svg can't run script on our origin.
    const base = file.name.split("/").pop()!;
    res.set({
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${base.replace(/[^\w. -]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(base)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });
    res.send(data);
  });
  return r;
}

async function dropOrphans(db: AppDeps["db"], uid: string) {
  const old = await db.artifact.findMany({ where: { userId: uid, runId: null, createdAt: { lt: new Date(Date.now() - ORPHAN_MS) } } });
  if (!old.length) return;
  await db.artifact.deleteMany({ where: { id: { in: old.map((a) => a.id) } } });
  await Promise.all(old.map((a) => deleteArtifactFile(a.storageKey).catch(() => {})));
}
