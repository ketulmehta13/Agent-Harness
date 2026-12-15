import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { CommandExitError, Sandbox, SandboxNotRunningError, TimeoutError } from "e2b";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { E2BSandbox } from "./e2b.js";
import type { E2BHandle } from "./e2b.js";
import { sandboxFromEnv } from "./from-env.js";

type RunOpts = { cwd?: string; onStdout?: (s: string) => void; onStderr?: (s: string) => void };

/** Fake SDK handle: `run` behaviour is scripted per test. */
function fake(run: (cmd: string, o: RunOpts) => Promise<unknown>) {
  const calls: { cmd: string; o: RunOpts }[] = [];
  const files = new Map<string, string>();
  const handle = {
    sandboxId: "sbx_1",
    commands: {
      run: (cmd: string, o: RunOpts) => {
        calls.push({ cmd, o });
        return run(cmd, o);
      },
    },
    files: {
      read: async (p: string) => files.get(p) ?? "",
      write: async (p: string, d: string) => {
        files.set(p, d);
        return { path: p };
      },
    },
    createSnapshot: async () => ({ snapshotId: "snap:1" }),
    pause: async () => true,
    kill: async () => true,
  } as unknown as E2BHandle;
  return { handle, calls, files };
}

describe("E2BSandbox (unit)", () => {
  it("runs in /home/user and streams stdout", async () => {
    const f = fake(async (_c, o) => {
      o.onStdout?.("hi\n");
      return { stdout: "hi\n", stderr: "", exitCode: 0 };
    });
    const chunks: string[] = [];
    const r = await new E2BSandbox(f.handle).exec("echo hi", { onStdout: (c) => chunks.push(c) });
    expect(r).toEqual({ stdout: "hi\n", stderr: "", exitCode: 0 });
    expect(chunks).toEqual(["hi\n"]);
    expect(f.calls[0]!.o.cwd).toBe("/home/user");
  });

  it("turns CommandExitError into a normal non-zero result", async () => {
    const f = fake(async () => {
      throw new CommandExitError({ exitCode: 3, stdout: "out", stderr: "bad" });
    });
    expect(await new E2BSandbox(f.handle).exec("exit 3")).toEqual({ stdout: "out", stderr: "bad", exitCode: 3 });
  });

  it("maps a command timeout to exit 124 and keeps partial output", async () => {
    const f = fake(async (_c, o) => {
      o.onStdout?.("partial");
      throw new TimeoutError("deadline exceeded");
    });
    const r = await new E2BSandbox(f.handle).exec("sleep 999", { timeoutMs: 10 });
    expect(r.exitCode).toBe(124);
    expect(r.stdout).toBe("partial");
  });

  it("rethrows when the sandbox itself is gone", async () => {
    const f = fake(async () => {
      throw new SandboxNotRunningError("not running");
    });
    await expect(new E2BSandbox(f.handle).exec("ls")).rejects.toBeInstanceOf(SandboxNotRunningError);
  });

  it("resolves relative file paths against the working dir", async () => {
    const f = fake(async () => ({}));
    const s = new E2BSandbox(f.handle);
    await s.writeFile("a/b.txt", "x");
    await s.writeFile("/tmp/c.txt", "y");
    expect([...f.files.keys()]).toEqual(["/home/user/a/b.txt", "/tmp/c.txt"]);
    expect(await s.readFile("a/b.txt")).toBe("x");
  });

  it("exposes id, snapshot id and an accurate description", async () => {
    const s = new E2BSandbox(fake(async () => ({})).handle, ["github.com"]);
    expect(s.id).toBe("sbx_1");
    expect(await s.checkpoint()).toBe("snap:1");
    expect(s.describe()).toContain("limited to: github.com");
    expect(new E2BSandbox(fake(async () => ({})).handle).describe()).toContain("no network");
  });
});

describe("sandboxFromEnv", () => {
  it("requires E2B_API_KEY for e2b and rejects unknown kinds", async () => {
    await expect(sandboxFromEnv({ env: { SANDBOX: "e2b" } })).rejects.toThrow(/E2B_API_KEY is empty/);
    await expect(sandboxFromEnv({ env: { SANDBOX: "vm" } })).rejects.toThrow(/Unknown SANDBOX/);
  });
});

// Live test against real E2B: runs only when E2B_API_KEY is set (in env or the repo's .env). Uses free-tier credits.
const envFile = resolve(import.meta.dirname, "../../../.env");
if (!process.env.E2B_API_KEY && existsSync(envFile)) process.loadEnvFile(envFile);
const hasKey = Boolean(process.env.E2B_API_KEY);

describe.skipIf(!hasKey)("E2BSandbox (live)", () => {
  let sbx: E2BSandbox;

  beforeAll(async () => {
    sbx = await E2BSandbox.create({ allowOut: ["github.com"], timeoutMs: 5 * 60_000 });
  }, 60_000);

  afterAll(async () => {
    await sbx?.kill();
  });

  it("execs, keeps files, and reports exit codes", async () => {
    await sbx.writeFile("hello.txt", "hi from host");
    const r = await sbx.exec("cat hello.txt; pwd; exit 7");
    expect(r.exitCode).toBe(7);
    expect(r.stdout).toContain("hi from host");
    expect(r.stdout).toContain("/home/user");
  }, 30_000);

  it("enforces the egress allowlist", async () => {
    const ok = await sbx.exec("curl -sS -m 10 -o /dev/null -w '%{http_code}' https://github.com");
    expect(ok.exitCode).toBe(0);
    const blocked = await sbx.exec("curl -sS -m 8 -o /dev/null https://example.com");
    expect(blocked.exitCode).not.toBe(0);
  }, 60_000);

  it("pauses and reconnects by id with state intact", async () => {
    await sbx.pause();
    const again = await E2BSandbox.connect(sbx.id);
    expect((await again.exec("cat hello.txt")).stdout).toBe("hi from host");
  }, 90_000);

  it("checkpoints to a snapshot id", async () => {
    const id = await sbx.checkpoint();
    expect(id).toBeTruthy();
    await Sandbox.deleteSnapshot(id); // snapshots persist until deleted
  }, 120_000);
});
