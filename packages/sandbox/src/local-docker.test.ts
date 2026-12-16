import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dockerAvailable, LocalDockerSandbox } from "./local-docker.js";

// Integration test: needs a running Docker daemon and the python:3.12-slim image. Skipped otherwise.
const hasDocker = await dockerAvailable();

describe.skipIf(!hasDocker)("LocalDockerSandbox (integration)", () => {
  let sbx: LocalDockerSandbox;

  beforeAll(async () => {
    sbx = await LocalDockerSandbox.create();
  }, 120_000);

  afterAll(async () => {
    await sbx?.kill();
  });

  it("runs commands in /workspace and returns exit codes", async () => {
    const r = await sbx.exec("pwd; echo err >&2; exit 3");
    expect(r.stdout.trim()).toBe("/workspace");
    expect(r.stderr.trim()).toBe("err");
    expect(r.exitCode).toBe(3);
  });

  it("streams stdout", async () => {
    const chunks: string[] = [];
    await sbx.exec("for i in 1 2 3; do echo $i; done", { onStdout: (c) => chunks.push(c) });
    expect(chunks.join("")).toBe("1\n2\n3\n");
  });

  it("round-trips files with awkward paths and content", async () => {
    const path = "dir with space/it's $HOME.txt";
    const data = "line1\n$(whoami) `id` 'quotes' \"dq\"\nünïcödé\n";
    await sbx.writeFile(path, data);
    expect(await sbx.readFile(path)).toBe(data);
  });

  it("connect() unpauses a paused container and keeps its files (idle thread resume)", async () => {
    await sbx.writeFile("keep.txt", "still here");
    await sbx.pause();
    const again = await LocalDockerSandbox.connect(sbx.id);
    expect((await again.exec("cat keep.txt")).stdout).toBe("still here");
  }, 60_000);

  it("times out long commands with exit code 124", async () => {
    const r = await sbx.exec("sleep 10", { timeoutMs: 1_000 });
    expect(r.exitCode).toBe(124);
  }, 30_000);

  it("has no network", async () => {
    const r = await sbx.exec(
      "python -c \"import socket; socket.create_connection(('1.1.1.1', 80), timeout=3)\"",
    );
    expect(r.exitCode).not.toBe(0);
  }, 30_000);

  it("kill is idempotent", async () => {
    const tmp = await LocalDockerSandbox.create();
    await tmp.kill();
    await expect(tmp.kill()).resolves.toBeUndefined();
  }, 60_000);

  // Rule 3: agent commands run in the container, never on the host.
  it("commands can't touch the host filesystem or the docker socket", async () => {
    const marker = `harness-escape-${Date.now()}`;
    const hostTmp = join(tmpdir(), marker);
    const r = await sbx.exec(`touch /tmp/${marker} ${marker} "$(echo ${marker}-sub)" && ls /tmp/${marker} ${marker}`);
    expect(r.exitCode).toBe(0); // the files exist inside the container...
    // ...and nowhere on the host.
    expect(existsSync(hostTmp)).toBe(false);
    expect(existsSync(join(process.cwd(), marker))).toBe(false);
    expect(existsSync(join(process.cwd(), `${marker}-sub`))).toBe(false);
    // No docker socket inside, so the agent can't start containers on the host.
    expect((await sbx.exec("test -S /var/run/docker.sock")).exitCode).not.toBe(0);
  });

  // Rule 4: host secrets reach the container only through an explicit env option.
  it("host env secrets never reach the container", async () => {
    const sentinel = `sentinel-${Date.now()}`;
    process.env.HARNESS_TEST_SECRET = sentinel;
    try {
      const r = await sbx.exec("env");
      expect(r.stdout).not.toContain(sentinel);
      expect(r.stdout).not.toContain("HARNESS_TEST_SECRET");
    } finally {
      delete process.env.HARNESS_TEST_SECRET;
    }
  });
});
