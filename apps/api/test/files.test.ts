import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteArtifactFile, saveArtifactFile } from "@harness/db";
import { INPUT_LIMITS } from "@harness/shared";
import { call, insertRun, setupApi, signUp } from "./helpers.js";

const ctx = setupApi();
const dir = mkdtempSync(path.join(tmpdir(), "harness-api-files-"));
beforeAll(() => void vi.stubEnv("ARTIFACTS_DIR", dir));
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const upload = (token: string | undefined, name: string, body: string | Uint8Array) =>
  fetch(`${ctx.base}/files?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body,
  }).then(async (r) => ({ status: r.status, body: (await r.json()) as Record<string, any> })); // eslint-disable-line @typescript-eslint/no-explicit-any

describe("run files", () => {
  it("uploads an input and attaches it to a new run, with a note in the task", async () => {
    const { token, userId } = await signUp(ctx);
    const up = await upload(token, "sales data.csv", "region,total\nnorth,3\n");
    expect(up).toMatchObject({ status: 201, body: { name: "sales data.csv", size: 21 } });
    const row = await ctx.db.artifact.findUniqueOrThrow({ where: { id: up.body.id } });
    expect(row).toMatchObject({ userId, runId: null, kind: "input" });

    const r = await call(ctx, "POST", "/runs", { token, body: { task: "Sum the totals", files: [up.body.id] } });
    expect(r.status).toBe(202);
    const started = ctx.control.calls.find((c) => c.op === "start")!.args[0] as { task: string; fileIds: string[] };
    expect(started.fileIds).toEqual([up.body.id]);
    expect(started.task).toContain("Sum the totals");
    expect(started.task).toContain("./inputs/");
    expect(started.task).toContain("- sales data.csv (21 B)");
    expect(started.task).not.toContain("north,3"); // names only, never contents
  });

  it("refuses bad uploads: no auth, wrong type, odd names, empty or too large", async () => {
    const { token } = await signUp(ctx);
    expect((await upload(undefined, "a.csv", "x")).status).toBe(401);
    expect(await upload(token, "run.exe", "x")).toMatchObject({ status: 400, body: { error: ".exe files aren't accepted" } });
    expect((await upload(token, ".env", "x")).status).toBe(400);
    expect((await upload(token, "a;rm -rf.csv", "x")).status).toBe(400);
    expect(await upload(token, "a.csv", "")).toMatchObject({ status: 400, body: { error: "the file is empty" } });
    const big = await upload(token, "big.csv", new Uint8Array(INPUT_LIMITS.maxBytes + 1));
    expect(big).toMatchObject({ status: 400, body: { error: "larger than 10 MB" } });
    expect(await ctx.db.artifact.count()).toBe(0);
  });

  it("refuses files that aren't the user's, are already used, or go to a chat thread", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    const theirs = await upload(b.token, "b.csv", "1");
    const used = await upload(a.token, "used.csv", "1");
    const run = await insertRun(ctx, a.userId);
    await ctx.db.artifact.update({ where: { id: used.body.id }, data: { runId: run.id } });
    const mine = await upload(a.token, "mine.csv", "1");

    for (const files of [[theirs.body.id], [used.body.id], ["nope"]]) {
      const r = await call(ctx, "POST", "/runs", { token: a.token, body: { task: "t", files } });
      expect(r.status).toBe(400);
    }
    const thread = await call(ctx, "POST", "/runs", { token: a.token, body: { task: "t", threadId: "t1", files: [mine.body.id] } });
    expect(thread).toMatchObject({ status: 400, body: { error: expect.stringContaining("chat thread") } });
    expect(ctx.control.calls.filter((c) => c.op === "start")).toHaveLength(0);
  });

  it("lists a run's files and downloads one as an attachment; other users get 404", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    const run = await insertRun(ctx, a.userId);
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]);
    await saveArtifactFile(`runs/${run.id}/out-x`, bytes);
    const out = await ctx.db.artifact.create({
      data: { userId: a.userId, runId: run.id, kind: "output", name: "charts/plot.png", size: bytes.length, sha256: "h", storageKey: `runs/${run.id}/out-x` },
    });

    const list = await call(ctx, "GET", `/runs/${run.id}/files`, { token: a.token });
    expect(list.body.items).toEqual([expect.objectContaining({ id: out.id, kind: "output", name: "charts/plot.png", size: 6 })]);
    expect(list.body.items[0]).not.toHaveProperty("storageKey");

    const res = await fetch(`${ctx.base}/runs/${run.id}/files/${out.id}`, { headers: { Authorization: `Bearer ${a.token}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toContain('attachment; filename="plot.png"');
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes);

    expect((await call(ctx, "GET", `/runs/${run.id}/files`, { token: b.token })).status).toBe(404);
    expect((await call(ctx, "GET", `/runs/${run.id}/files/${out.id}`, { token: b.token })).status).toBe(404);

    await deleteArtifactFile(out.storageKey);
    expect((await call(ctx, "GET", `/runs/${run.id}/files/${out.id}`, { token: a.token })).status).toBe(410);
  });
});
