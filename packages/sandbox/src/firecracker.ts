// HIDDEN / EXPERIMENTAL (2026-12-22): not offered to users and no real VM booted yet; only SANDBOX=firecracker
// in .env selects it. Kept for later, do not remove.
// Self-hosted microVM sandbox (feature 23): one Firecracker VM per run, KVM-isolated, no network device at all.
// Commands go to an exec agent in the guest over vsock (fc-agent.ts); the VM is configured over its API socket
// (fc-api.ts). Needs a Linux host with /dev/kvm, the firecracker binary, a kernel and a rootfs built with
// packages/sandbox/firecracker/build-rootfs.sh. Everything host-side lives under FIRECRACKER_DIR:
//   vms/<id>/        rootfs.ext4 (the VM's own copy), api.sock, v.sock, pid, paused, fc.log
//   snapshots/<id>/  vmstate, mem, rootfs.ext4, done
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { callAgent, vsockDialer, type AgentDialer, type AgentReply } from "./fc-agent.js";
import { bootVm, createSnapshot, loadSnapshot, pauseVm, resumeVm, socketApi, type FcApi } from "./fc-api.js";
import type { AgentSandbox, ExecOptions, ExecResult } from "./sandbox.js";

export type FirecrackerConfig = {
  /** Host folder for VMs and snapshots. */
  dir: string;
  /** Uncompressed guest kernel (vmlinux) with virtio-blk and virtio-vsock. */
  kernel: string;
  /** Base rootfs (ext4) from build-rootfs.sh; each VM gets its own copy. */
  rootfs: string;
  binary: string;
  vcpus: number;
  memMib: number;
};

/** The host operations the sandbox needs; the real ones below, fakes in tests (no KVM on CI or Windows). */
export type FcHost = {
  launch(binary: string, vmDir: string): Promise<number>;
  alive(pid: number): boolean;
  stop(pid: number): void;
  api(socketPath: string): FcApi;
  dialer(udsPath: string): AgentDialer;
  waitForFile(path: string, timeoutMs: number): Promise<void>;
};

const WORKDIR = "/workspace";
const DEFAULT_TIMEOUT_MS = 60_000;
/** Ids become folder names: no separators, no "..". */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const safeId = (id: string, what: string) => {
  if (!SAFE_ID.test(id) || id.includes("..")) throw new Error(`invalid Firecracker ${what} id: ${id.slice(0, 40)}`);
  return id;
};

export function firecrackerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): FirecrackerConfig {
  const dir = env.FIRECRACKER_DIR || "/var/lib/harness-fc";
  const num = (name: string, fallback: number) => {
    const n = Number(env[name] || fallback);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
    return n;
  };
  return {
    dir,
    kernel: env.FIRECRACKER_KERNEL || join(dir, "vmlinux"),
    rootfs: env.FIRECRACKER_ROOTFS || join(dir, "rootfs.ext4"),
    binary: env.FIRECRACKER_BIN || "firecracker",
    vcpus: num("FIRECRACKER_VCPUS", 1),
    memMib: num("FIRECRACKER_MEM_MIB", 512),
  };
}

export const realFcHost: FcHost = {
  async launch(binary, vmDir) {
    if (process.platform !== "linux" || !existsSync("/dev/kvm")) {
      throw new Error("SANDBOX=firecracker needs a Linux host with /dev/kvm (see packages/sandbox/firecracker/README.md)");
    }
    const log = openSync(join(vmDir, "fc.log"), "a");
    try {
      // Detached: the VM outlives this activity; later activities reattach by id (connect).
      const child = spawn(binary, ["--api-sock", "api.sock"], { cwd: vmDir, detached: true, stdio: ["ignore", log, log] });
      await new Promise<void>((ok, fail) => {
        child.once("spawn", ok);
        child.once("error", fail);
      });
      child.unref();
      return child.pid!;
    } finally {
      closeSync(log);
    }
  },
  alive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
  stop(pid) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  },
  api: (p) => socketApi(p),
  dialer: (p) => vsockDialer(p),
  async waitForFile(path, timeoutMs) {
    const until = Date.now() + timeoutMs;
    while (!existsSync(path)) {
      if (Date.now() > until) throw new Error(`timed out waiting for ${path}`);
      await sleep(50);
    }
  },
};

export class FirecrackerSandbox implements AgentSandbox {
  private readonly vmDir: string;
  private constructor(
    readonly id: string,
    private readonly cfg: FirecrackerConfig,
    private readonly host: FcHost,
  ) {
    this.vmDir = resolve(cfg.dir, "vms", id);
  }

  private get api() {
    return this.host.api(join(this.vmDir, "api.sock"));
  }
  private get dial() {
    return this.host.dialer(join(this.vmDir, "v.sock"));
  }
  private snapDir(id: string) {
    return resolve(this.cfg.dir, "snapshots", safeId(id, "snapshot"));
  }

  /**
   * Boots a VM, or restores one from a checkpoint. A deterministic name (harness-<runId>) makes it idempotent:
   * a retried createSandbox finds the VM still running and reuses it.
   */
  static async create(cfg: FirecrackerConfig, opts: { name?: string; fromSnapshot?: string } = {}, host: FcHost = realFcHost): Promise<FirecrackerSandbox> {
    const sbx = new FirecrackerSandbox(safeId(opts.name ?? `fc-${randomUUID().slice(0, 12)}`, "sandbox"), cfg, host);
    const pid = await sbx.pid();
    if (pid !== null && host.alive(pid)) {
      await sbx.waitForAgent();
      return sbx;
    }
    // A dead VM from an earlier attempt: start over in a clean folder.
    await rm(sbx.vmDir, { recursive: true, force: true });
    const snap = opts.fromSnapshot ? sbx.snapDir(opts.fromSnapshot) : null;
    if (snap && !existsSync(join(snap, "done"))) throw new Error(`Firecracker snapshot not found: ${opts.fromSnapshot}`);

    await mkdir(sbx.vmDir, { recursive: true });
    await copyFile(snap ? join(snap, "rootfs.ext4") : cfg.rootfs, join(sbx.vmDir, "rootfs.ext4"));
    const started = await host.launch(cfg.binary, sbx.vmDir);
    await writeFile(join(sbx.vmDir, "pid"), String(started));
    try {
      await host.waitForFile(join(sbx.vmDir, "api.sock"), 5_000);
      if (snap) await loadSnapshot(sbx.api, join(snap, "vmstate"), join(snap, "mem"));
      else await bootVm(sbx.api, { vcpus: cfg.vcpus, memMib: cfg.memMib, kernel: resolve(cfg.kernel) });
      await sbx.waitForAgent();
    } catch (err) {
      await sbx.kill();
      throw err;
    }
    return sbx;
  }

  /** Reattach by id: how each activity, on any worker of this host, finds the run's VM. */
  static async connect(id: string, cfg: FirecrackerConfig, host: FcHost = realFcHost): Promise<FirecrackerSandbox> {
    const sbx = new FirecrackerSandbox(safeId(id, "sandbox"), cfg, host);
    const pid = await sbx.pid();
    if (pid === null || !host.alive(pid)) throw new Error(`Firecracker sandbox ${id} is not running`);
    return sbx;
  }

  describe(): string {
    return `Firecracker microVM (Linux, python3 and git), working directory ${WORKDIR}, no network access`;
  }

  async exec(cmd: string, o: ExecOptions = {}): Promise<ExecResult> {
    await this.ensureRunning();
    const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let stdout = "";
    // Per-call env (secrets) travels inside the request over vsock: never a host command line or a file.
    const final = await callAgent(this.dial, { op: "exec", cmd, cwd: WORKDIR, timeoutMs, ...(o.env && Object.keys(o.env).length ? { env: o.env } : {}) }, {
      // The guest enforces the timeout; the host deadline only catches a hung agent.
      deadlineMs: timeoutMs + 10_000,
      onReply: (r) => {
        if (r.type !== "stdout") return;
        stdout += r.data;
        o.onStdout?.(r.data);
      },
    });
    const exit = expect(final, "exit");
    return { stdout, stderr: exit.stderr, exitCode: exit.exitCode };
  }

  async readFile(path: string): Promise<string> {
    await this.ensureRunning();
    const r = expect(await callAgent(this.dial, { op: "read", path }, { deadlineMs: 30_000 }), "file");
    return Buffer.from(r.data, "base64").toString("utf8");
  }

  async writeFile(path: string, data: string): Promise<void> {
    await this.ensureRunning();
    expect(await callAgent(this.dial, { op: "write", path, data: Buffer.from(data, "utf8").toString("base64") }, { deadlineMs: 30_000 }), "ok");
  }

  /**
   * Full snapshot: memory + device state from Firecracker, plus a copy of the disk taken while the VM is paused,
   * so memory and disk match. A given name is reused (a retried checkpoint activity doesn't snapshot twice).
   */
  async checkpoint(name?: string): Promise<string> {
    const id = name ?? `${this.id}-${randomUUID().slice(0, 8)}`;
    const dir = this.snapDir(id);
    if (existsSync(join(dir, "done"))) return id;
    const wasPaused = this.paused();
    if (!wasPaused) await pauseVm(this.api);
    try {
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      await createSnapshot(this.api, join(dir, "vmstate"), join(dir, "mem"));
      await copyFile(join(this.vmDir, "rootfs.ext4"), join(dir, "rootfs.ext4"));
      await writeFile(join(dir, "done"), new Date().toISOString());
    } finally {
      if (!wasPaused) await resumeVm(this.api);
    }
    return id;
  }

  /** Pauses the vCPUs (memory stays). The next exec/read/write resumes it. */
  async pause(): Promise<void> {
    if (this.paused()) return;
    await pauseVm(this.api);
    await writeFile(join(this.vmDir, "paused"), "1");
  }

  async kill(): Promise<void> {
    const pid = await this.pid();
    if (pid !== null) this.host.stop(pid);
    await rm(this.vmDir, { recursive: true, force: true });
  }

  private paused() {
    return existsSync(join(this.vmDir, "paused"));
  }

  private async ensureRunning() {
    if (!this.paused()) return;
    await resumeVm(this.api);
    await rm(join(this.vmDir, "paused"), { force: true });
  }

  private async pid(): Promise<number | null> {
    try {
      const n = Number((await readFile(join(this.vmDir, "pid"), "utf8")).trim());
      return Number.isInteger(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  }

  /** The guest boots in about a second; the agent answers once init has started it. */
  private async waitForAgent(timeoutMs = 20_000) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      try {
        await this.host.waitForFile(join(this.vmDir, "v.sock"), 1_000);
        expect(await callAgent(this.dial, { op: "ping" }, { deadlineMs: 2_000 }), "ok");
        return;
      } catch (err) {
        if (Date.now() > until) throw new Error(`Firecracker guest agent did not start: ${(err as Error).message}`, { cause: err });
        await sleep(200);
      }
    }
  }
}

function expect<T extends AgentReply["type"]>(r: AgentReply, type: T): Extract<AgentReply, { type: T }> {
  if (r.type !== type) throw new Error(`sandbox agent answered ${r.type}, expected ${type}`);
  return r as Extract<AgentReply, { type: T }>;
}
