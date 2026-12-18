import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callAgent, vsockDialer, type AgentRequest } from "./fc-agent.js";
import { socketApi, type FcApi } from "./fc-api.js";
import { FirecrackerSandbox, firecrackerConfigFromEnv, type FcHost, type FirecrackerConfig } from "./firecracker.js";

// No KVM on Windows or CI: Firecracker and the guest are faked. The fake guest speaks the real wire protocol over a
// real local socket, so callAgent and the sandbox are exercised end to end on the host side.
// Live check on a KVM host: packages/sandbox/firecracker/smoke.sh (see its README).

const sockPath = () => (process.platform === "win32" ? `\\\\.\\pipe\\fc-test-${randomUUID()}` : join(tmpdir(), `fc-${randomUUID().slice(0, 8)}.sock`));

const servers: Server[] = [];
async function listen(server: Server | ReturnType<typeof createHttpServer>): Promise<string> {
  const path = sockPath();
  await new Promise<void>((ok) => server.listen(path, ok));
  servers.push(server as Server);
  return path;
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((ok) => s.close(ok))));
});

type Guest = { files: Map<string, string>; requests: AgentRequest[] };

/** A stand-in for guest-agent.py: one JSON request per connection, JSON reply lines. */
async function fakeGuest(): Promise<{ guest: Guest; path: string }> {
  const guest: Guest = { files: new Map(), requests: [] };
  const server = createServer((sock) => {
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("data", (c: string) => {
      buf += c;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl)) as AgentRequest;
      guest.requests.push(req);
      const send = (o: unknown) => sock.write(`${JSON.stringify(o)}\n`);
      if (req.op === "ping") send({ type: "ok" });
      else if (req.op === "read") {
        const f = guest.files.get(req.path);
        if (f === undefined) send({ type: "error", message: `FileNotFoundError: ${req.path}` });
        else send({ type: "file", data: Buffer.from(f).toString("base64") });
      } else if (req.op === "write") {
        guest.files.set(req.path, Buffer.from(req.data, "base64").toString("utf8"));
        send({ type: "ok" });
      } else if (req.op === "exec") {
        if (req.cmd === "hang") return; // never answers: the host deadline must fire
        send({ type: "stdout", data: "line 1\n" });
        send({ type: "stdout", data: `token=${req.env?.TOKEN ?? ""}\n` });
        send({ type: "exit", exitCode: req.cmd === "false" ? 1 : 0, stderr: req.cmd === "false" ? "boom" : "" });
      }
      sock.end();
    });
  });
  return { guest, path: await listen(server) };
}

type Calls = { method: string; path: string; body: unknown }[];

function fakeHost(guestPath: string, calls: Calls, opts: { failBoot?: boolean } = {}) {
  const alive = new Set<number>();
  const launched: string[] = [];
  let nextPid = 4000;
  const api: FcApi = {
    async put(path, body) {
      calls.push({ method: "PUT", path, body });
      if (opts.failBoot && path === "/actions") throw new Error("Firecracker PUT /actions failed (400): bad kernel");
    },
    async patch(path, body) {
      calls.push({ method: "PATCH", path, body });
    },
  };
  const host: FcHost = {
    async launch(_binary, vmDir) {
      launched.push(vmDir);
      const pid = nextPid++;
      alive.add(pid);
      return pid;
    },
    alive: (pid) => alive.has(pid),
    stop: (pid) => void alive.delete(pid),
    api: () => api,
    // The fake Firecracker already did the CONNECT handshake: dial the guest directly.
    dialer: () => () =>
      new Promise<Socket>((ok, fail) => {
        const s = connect(guestPath, () => ok(s));
        s.once("error", fail);
      }),
    waitForFile: async () => {},
  };
  return { host, alive, launched };
}

let dir: string;
let cfg: FirecrackerConfig;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fc-test-"));
  await writeFile(join(dir, "rootfs.ext4"), "base-image");
  cfg = { dir, kernel: join(dir, "vmlinux"), rootfs: join(dir, "rootfs.ext4"), binary: "firecracker", vcpus: 2, memMib: 1024 };
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("FirecrackerSandbox", () => {
  it("boots a VM with no network device and runs commands through the guest agent", async () => {
    const { guest, path } = await fakeGuest();
    const calls: Calls = [];
    const { host } = fakeHost(path, calls);
    const sbx = await FirecrackerSandbox.create(cfg, { name: "harness-run1" }, host);

    expect(calls.map((c) => c.path)).toEqual(["/machine-config", "/boot-source", "/drives/rootfs", "/vsock", "/actions"]);
    expect(calls[0]!.body).toEqual({ vcpu_count: 2, mem_size_mib: 1024, smt: false });
    expect(calls.some((c) => c.path.startsWith("/network-interfaces"))).toBe(false);
    expect(await readFile(join(dir, "vms", "harness-run1", "rootfs.ext4"), "utf8")).toBe("base-image");

    const chunks: string[] = [];
    const r = await sbx.exec("echo hi", { env: { TOKEN: "s3cret" }, onStdout: (s) => chunks.push(s) });
    expect(r).toEqual({ stdout: "line 1\ntoken=s3cret\n", stderr: "", exitCode: 0 });
    expect(chunks).toHaveLength(2);
    const execReq = guest.requests.find((q) => q.op === "exec");
    expect(execReq).toMatchObject({ cmd: "echo hi", cwd: "/workspace", env: { TOKEN: "s3cret" } });

    expect((await sbx.exec("false")).exitCode).toBe(1);
    await sbx.writeFile("/workspace/a.txt", "héllo");
    expect(await sbx.readFile("/workspace/a.txt")).toBe("héllo");
    await expect(sbx.readFile("/missing")).rejects.toThrow(/FileNotFoundError/);
  });

  it("omits env from the request when there is none", async () => {
    const { guest, path } = await fakeGuest();
    const sbx = await FirecrackerSandbox.create(cfg, { name: "noenv" }, fakeHost(path, []).host);
    await sbx.exec("ls");
    expect(guest.requests.find((q) => q.op === "exec")).not.toHaveProperty("env");
  });

  it("reuses a live VM on a retried create, and restarts a dead one", async () => {
    const { path } = await fakeGuest();
    const calls: Calls = [];
    const { host, alive, launched } = fakeHost(path, calls);
    await FirecrackerSandbox.create(cfg, { name: "harness-r" }, host);
    await FirecrackerSandbox.create(cfg, { name: "harness-r" }, host);
    expect(launched).toHaveLength(1);

    alive.clear(); // the VM died (host reboot, OOM)
    await FirecrackerSandbox.create(cfg, { name: "harness-r" }, host);
    expect(launched).toHaveLength(2);
  });

  it("kills the VM and cleans its folder when boot fails", async () => {
    const { path } = await fakeGuest();
    const { host, alive } = fakeHost(path, [], { failBoot: true });
    await expect(FirecrackerSandbox.create(cfg, { name: "bad" }, host)).rejects.toThrow(/bad kernel/);
    expect(alive.size).toBe(0);
    expect(existsSync(join(dir, "vms", "bad"))).toBe(false);
  });

  it("checkpoints once per name with the VM paused, and restores from it", async () => {
    const { path } = await fakeGuest();
    const calls: Calls = [];
    const { host } = fakeHost(path, calls);
    const sbx = await FirecrackerSandbox.create(cfg, { name: "harness-c" }, host);
    await writeFile(join(dir, "vms", "harness-c", "rootfs.ext4"), "after-work");
    calls.length = 0;

    expect(await sbx.checkpoint("harness-c-step3")).toBe("harness-c-step3");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["PATCH /vm", "PUT /snapshot/create", "PATCH /vm"]);
    expect(calls[0]!.body).toEqual({ state: "Paused" });
    expect(calls[2]!.body).toEqual({ state: "Resumed" });
    const snap = join(dir, "snapshots", "harness-c-step3");
    expect(await readFile(join(snap, "rootfs.ext4"), "utf8")).toBe("after-work");

    calls.length = 0;
    await sbx.checkpoint("harness-c-step3"); // a retried activity: no second snapshot
    expect(calls).toHaveLength(0);

    await FirecrackerSandbox.create(cfg, { name: "harness-fork", fromSnapshot: "harness-c-step3" }, host);
    expect(calls.map((c) => c.path)).toEqual(["/snapshot/load"]);
    expect(calls[0]!.body).toMatchObject({ snapshot_path: join(snap, "vmstate"), resume_vm: true });
    expect(await readFile(join(dir, "vms", "harness-fork", "rootfs.ext4"), "utf8")).toBe("after-work");
  });

  it("refuses an unknown snapshot", async () => {
    const { path } = await fakeGuest();
    await expect(FirecrackerSandbox.create(cfg, { name: "x", fromSnapshot: "nope" }, fakeHost(path, []).host)).rejects.toThrow(/snapshot not found/);
  });

  it("resumes a paused VM on the next command", async () => {
    const { path } = await fakeGuest();
    const calls: Calls = [];
    const sbx = await FirecrackerSandbox.create(cfg, { name: "p" }, fakeHost(path, calls).host);
    calls.length = 0;
    await sbx.pause();
    await sbx.pause(); // already paused: no second call
    expect(calls).toEqual([{ method: "PATCH", path: "/vm", body: { state: "Paused" } }]);
    await sbx.exec("ls");
    expect(calls[1]).toEqual({ method: "PATCH", path: "/vm", body: { state: "Resumed" } });
    expect(existsSync(join(dir, "vms", "p", "paused"))).toBe(false);
  });

  it("connects to a running VM by id, and fails for a stopped one", async () => {
    const { path } = await fakeGuest();
    const { host } = fakeHost(path, []);
    const sbx = await FirecrackerSandbox.create(cfg, { name: "k" }, host);
    const again = await FirecrackerSandbox.connect("k", cfg, host);
    expect((await again.exec("ls")).exitCode).toBe(0);

    await sbx.kill();
    expect(existsSync(join(dir, "vms", "k"))).toBe(false);
    await expect(FirecrackerSandbox.connect("k", cfg, host)).rejects.toThrow(/not running/);
  });

  it("rejects ids that could escape its folder", async () => {
    const { host } = fakeHost("unused", []);
    for (const bad of ["../etc", "a/b", "..", "a\\b", ""]) {
      await expect(FirecrackerSandbox.create(cfg, { name: bad }, host)).rejects.toThrow(/invalid Firecracker sandbox id/);
    }
    await expect(FirecrackerSandbox.connect("../x", cfg, host)).rejects.toThrow(/invalid/);
  });
});

describe("firecrackerConfigFromEnv", () => {
  it("derives paths from FIRECRACKER_DIR and validates sizes", () => {
    const c = firecrackerConfigFromEnv({ FIRECRACKER_DIR: "/srv/fc" });
    expect(c).toMatchObject({ dir: "/srv/fc", binary: "firecracker", vcpus: 1, memMib: 512 });
    expect(c.kernel.replaceAll("\\", "/")).toBe("/srv/fc/vmlinux");
    expect(() => firecrackerConfigFromEnv({ FIRECRACKER_MEM_MIB: "lots" })).toThrow(/FIRECRACKER_MEM_MIB/);
  });
});

describe("callAgent", () => {
  it("fails when the agent hangs past the deadline", async () => {
    const { path } = await fakeGuest();
    const dial = () => new Promise<Socket>((ok) => { const s = connect(path, () => ok(s)); });
    await expect(callAgent(dial, { op: "exec", cmd: "hang", cwd: "/", timeoutMs: 1 }, { deadlineMs: 150 })).rejects.toThrow(/did not answer/);
  });
});

describe("vsockDialer", () => {
  it("does the CONNECT handshake and keeps bytes that arrive with the OK line", async () => {
    const seen: string[] = [];
    const path = await listen(
      createServer((s) => {
        s.once("data", (d) => {
          seen.push(d.toString());
          s.end(`OK 1073741824\n${JSON.stringify({ type: "ok" })}\n`);
        });
      }),
    );
    const sock = await vsockDialer(path)();
    const reply = await new Promise<string>((ok) => {
      let b = "";
      sock.on("data", (c) => (b += c.toString()));
      sock.on("end", () => ok(b));
      sock.resume();
    });
    expect(seen[0]).toBe("CONNECT 52\n");
    expect(JSON.parse(reply)).toEqual({ type: "ok" });
  });

  it("fails when Firecracker refuses the port", async () => {
    const path = await listen(createServer((s) => s.once("data", () => s.end("FAILURE\n"))));
    await expect(vsockDialer(path)()).rejects.toThrow(/handshake refused/);
  });
});

describe("socketApi", () => {
  it("sends JSON over the socket and surfaces fault_message", async () => {
    const got: { method: string | undefined; url: string | undefined; body: string }[] = [];
    const path = await listen(
      createHttpServer((req, res) => {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          got.push({ method: req.method, url: req.url, body });
          if (req.url === "/bad") {
            res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ fault_message: "Invalid kernel path" }));
          } else res.writeHead(204).end();
        });
      }),
    );
    const api = socketApi(path);
    await api.patch("/vm", { state: "Paused" });
    expect(got[0]).toEqual({ method: "PATCH", url: "/vm", body: '{"state":"Paused"}' });
    await expect(api.put("/bad", {})).rejects.toThrow(/\(400\): Invalid kernel path/);
  });
});
