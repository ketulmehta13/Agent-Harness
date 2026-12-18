// Files in and out of the sandbox, against real Postgres rows and a temp ARTIFACTS_DIR. The sandbox is
// an in-memory fake that understands the few commands files.ts sends (nothing runs on the host).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentSandbox, ExecResult } from "@harness/sandbox";
import type * as Context from "./context.js";

const artifactsDir = mkdtempSync(path.join(tmpdir(), "harness-artifacts-"));
await vi.hoisted(async () => {
  const { WORKER_TEST_DATABASE_URL } = await import("../../test/db-url.js");
  process.env.DATABASE_URL = WORKER_TEST_DATABASE_URL;
  process.env.LLM_PROVIDER = "groq";
  process.env.GROQ_API_KEY ||= "test-key-unused";
  delete (globalThis as { prisma?: unknown }).prisma;
});
process.env.ARTIFACTS_DIR = artifactsDir;

const files = new Map<string, Buffer>();
const ok = (stdout: string): ExecResult => ({ stdout, stderr: "", exitCode: 0 });
const fake: AgentSandbox = {
  id: "fake",
  writeFile: async (p, data) => void files.set(p, Buffer.from(data)),
  readFile: async (p) => files.get(p)?.toString() ?? "",
  exec: async (cmd) => {
    let m = cmd.match(/^base64 -d '([^']+)' > '([^']+)' && rm -f '/);
    if (m) {
      files.set(m[2]!, Buffer.from(files.get(m[1]!)!.toString(), "base64"));
      files.delete(m[1]!);
      return ok("");
    }
    if (cmd.includes("find . -type f")) {
      return ok([...files].filter(([k]) => k.startsWith("outputs/")).map(([k, v]) => `${v.length}\t${k.slice(8)}`).join("\n"));
    }
    m = cmd.match(/^base64 -w0 -- '([^']+)'$/);
    if (m) return files.has(m[1]!) ? ok(files.get(m[1]!)!.toString("base64")) : { stdout: "", stderr: "missing", exitCode: 1 };
    throw new Error(`unexpected command: ${cmd}`);
  },
  checkpoint: async () => "",
  pause: async () => {},
  kill: async () => {},
};
// Outside a Temporal activity there's nothing to heartbeat to.
vi.mock("./context.js", async (orig) => ({
  ...(await orig<typeof Context>()),
  sandboxFor: async () => fake,
  withHeartbeat: <T>(fn: () => Promise<T>) => fn(),
}));

const { prisma, readArtifactFile, saveArtifactFile, sha256 } = await import("@harness/db");
const { collectOutputs, parseListing, stageInputs } = await import("./files.js");
const { startRun } = await import("./run.js");

const tag = `files-${Date.now().toString(36)}`;
let userId: string;
let otherId: string;

async function upload(owner: string, name: string, data: Buffer) {
  const key = `uploads/${tag}-${name.replace(/\W/g, "")}-${owner.slice(-6)}`;
  await saveArtifactFile(key, data);
  return prisma.artifact.create({ data: { userId: owner, kind: "input", name, size: data.length, sha256: sha256(data), storageKey: key } });
}

beforeAll(async () => {
  userId = (await prisma.user.create({ data: { email: `${tag}@example.com`, passwordHash: "x" } })).id;
  otherId = (await prisma.user.create({ data: { email: `${tag}-2@example.com`, passwordHash: "x" } })).id;
});
afterAll(async () => {
  await prisma.run.deleteMany({ where: { userId: { in: [userId, otherId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } }); // artifacts cascade
  await prisma.$disconnect();
  rmSync(artifactsDir, { recursive: true, force: true });
});

describe("files in and out", () => {
  it("startRun attaches only the user's own unattached uploads; stageInputs copies them byte for byte", async () => {
    const csv = await upload(userId, "data.csv", Buffer.from("a,b\n1,2\n"));
    const png = await upload(userId, "chart.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10]));
    const theirs = await upload(otherId, "secret.csv", Buffer.from("x"));
    const runId = `${tag}-run1`;
    const req = { source: "api" as const, userId, task: "t", idempotencyKey: `${tag}:1`, fileIds: [csv.id, png.id, theirs.id] };
    await startRun({ runId, workflowId: `wf-${runId}`, req });
    await startRun({ runId, workflowId: `wf-${runId}`, req }); // a retried activity changes nothing

    const attached = await prisma.artifact.findMany({ where: { runId }, orderBy: { name: "asc" } });
    expect(attached.map((a) => a.name)).toEqual(["chart.png", "data.csv"]);
    expect((await prisma.artifact.findUniqueOrThrow({ where: { id: theirs.id } })).runId).toBeNull();

    expect(await stageInputs({ runId, sandboxId: "fake" })).toEqual({ staged: ["chart.png", "data.csv"] });
    expect(files.get("inputs/data.csv")!.toString()).toBe("a,b\n1,2\n");
    expect([...files.get("inputs/chart.png")!]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10]);
    expect([...files.keys()].some((k) => k.endsWith(".b64"))).toBe(false);
  });

  it("collectOutputs saves outputs to disk once, updates changed ones, and skips bad names", async () => {
    const runId = `${tag}-run2`;
    await startRun({ runId, workflowId: `wf-${runId}`, req: { source: "api", userId, task: "t", idempotencyKey: `${tag}:2` } });
    files.set("outputs/result.csv", Buffer.from("total\n3\n"));
    files.set("outputs/charts/plot.png", Buffer.from([1, 2, 3, 0, 255]));
    files.set("outputs/.hidden", Buffer.from("x"));
    files.set("outputs/a/b/c/deep.txt", Buffer.from("x"));
    files.set("outputs/bad'name.txt", Buffer.from("x"));

    const first = await collectOutputs({ runId, userId, sandboxId: "fake" });
    expect(first.saved).toEqual(["charts/plot.png", "result.csv"]);
    expect(first.skipped.map((s) => s.name).sort()).toEqual([".hidden", "a/b/c/deep.txt", "bad'name.txt"]);
    const row = await prisma.artifact.findUniqueOrThrow({ where: { runId_kind_name: { runId, kind: "output", name: "result.csv" } } });
    expect(row).toMatchObject({ userId, size: 8 });
    expect((await readArtifactFile(row.storageKey)).toString()).toBe("total\n3\n");

    // Same files again: nothing rewritten. A changed file: same row and key, new bytes.
    expect((await collectOutputs({ runId, userId, sandboxId: "fake" })).saved).toEqual([]);
    files.set("outputs/result.csv", Buffer.from("total\n4\n"));
    expect((await collectOutputs({ runId, userId, sandboxId: "fake" })).saved).toEqual(["result.csv"]);
    const updated = await prisma.artifact.findUniqueOrThrow({ where: { id: row.id } });
    expect(updated.storageKey).toBe(row.storageKey);
    expect((await readArtifactFile(updated.storageKey)).toString()).toBe("total\n4\n");
    for (const k of [...files.keys()]) if (k.startsWith("outputs/")) files.delete(k);
  });

  it("parseListing reads find's size<TAB>path lines and ignores noise", () => {
    expect(parseListing("12\tb.txt\nnot a line\n3\ta.csv\n")).toEqual([
      { size: 3, path: "a.csv" },
      { size: 12, path: "b.txt" },
    ]);
  });
});
