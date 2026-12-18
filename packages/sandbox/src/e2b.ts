import { CommandExitError, Sandbox, SandboxNotRunningError, TimeoutError } from "e2b";
import type { AgentSandbox, ExecOptions, ExecResult } from "./sandbox.js";

export type E2BSandboxOptions = {
  /** Template name/id, or a snapshot id from checkpoint(). Default: E2B's `base` (Debian, Python 3, Node, git). */
  template?: string;
  /**
   * Egress allowlist: domains ("github.com", "*.github.com"), IPs or CIDRs. Everything else is denied.
   * Omitted or [] = no network at all. Domains only filter ports 80/443 (HTTP Host / TLS SNI).
   */
  allowOut?: string[];
  /** Sandbox lifetime before E2B kills it. Default 15 min (Hobby plan max: 1 h). */
  timeoutMs?: number;
  /** Env vars inside the sandbox. Only pass secrets a tool actually needs (rule 4). */
  envs?: Record<string, string>;
  metadata?: Record<string, string>;
};

/** The slice of the E2B SDK we use; lets tests inject a fake. */
export type E2BHandle = Pick<Sandbox, "sandboxId" | "commands" | "files" | "createSnapshot" | "pause" | "kill">;

const WORKDIR = "/home/user";
const DEFAULT_EXEC_TIMEOUT_MS = 60_000;
const DEFAULT_LIFETIME_MS = 15 * 60_000;

/**
 * AgentSandbox on an E2B Firecracker microVM: a real VM boundary, unlike Docker's shared kernel.
 * The E2B API key is read by the SDK from E2B_API_KEY in this (host) process; it never enters the VM.
 */
export class E2BSandbox implements AgentSandbox {
  constructor(
    private readonly sbx: E2BHandle,
    private readonly allowOut: string[] = [],
  ) {}

  get id(): string {
    return this.sbx.sandboxId;
  }

  static async create(opts: E2BSandboxOptions = {}): Promise<E2BSandbox> {
    const allowOut = opts.allowOut ?? [];
    const sandboxOpts = {
      timeoutMs: opts.timeoutMs ?? DEFAULT_LIFETIME_MS,
      ...(opts.envs ? { envs: opts.envs } : {}),
      ...(opts.metadata ? { metadata: opts.metadata } : {}),
      // Deny-all by default (rule 3); allowOut entries take precedence over the deny.
      ...(allowOut.length
        ? { network: { allowOut, denyOut: ["0.0.0.0/0"] } }
        : { allowInternetAccess: false }),
    };
    const sbx = opts.template ? await Sandbox.create(opts.template, sandboxOpts) : await Sandbox.create(sandboxOpts);
    return new E2BSandbox(sbx, allowOut);
  }

  /**
   * Reattach to a running or paused sandbox (connecting resumes a paused one).
   * Pass the original allowOut only to describe it to the model; E2B keeps the real network config.
   */
  static async connect(sandboxId: string, allowOut: string[] = []): Promise<E2BSandbox> {
    return new E2BSandbox(await Sandbox.connect(sandboxId), allowOut);
  }

  describe(): string {
    const net = this.allowOut.length
      ? `Outbound network is limited to: ${this.allowOut.join(", ")} (HTTPS/HTTP only; use https:// URLs, not ssh).`
      : "There is no network access.";
    return `Debian Linux microVM with Python 3, pip, Node.js and git. Working directory ${WORKDIR}; you are the non-root user "user". ${net}`;
  }

  async exec(cmd: string, o: ExecOptions = {}): Promise<ExecResult> {
    // Collect output ourselves too, so a timeout still returns what was printed before it.
    let stdout = "";
    let stderr = "";
    try {
      const r = await this.sbx.commands.run(cmd, {
        cwd: WORKDIR,
        timeoutMs: o.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
        ...(o.env ? { envs: o.env } : {}),
        onStdout: (s) => {
          stdout += s;
          o.onStdout?.(s);
        },
        onStderr: (s) => {
          stderr += s;
        },
      });
      return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode };
    } catch (err) {
      // The SDK throws on a non-zero exit; for the agent that's a normal result, not an error.
      if (err instanceof CommandExitError) {
        return { stdout: err.stdout, stderr: err.stderr, exitCode: err.exitCode };
      }
      // Command deadline. SandboxNotRunningError is also a TimeoutError but means the VM is gone.
      if (err instanceof TimeoutError && !(err instanceof SandboxNotRunningError)) {
        return { stdout, stderr: `${stderr}\n[timed out]`, exitCode: 124 };
      }
      throw err;
    }
  }

  async readFile(path: string): Promise<string> {
    return this.sbx.files.read(abs(path));
  }

  async writeFile(path: string, data: string): Promise<void> {
    // files.write creates missing parent directories.
    await this.sbx.files.write(abs(path), data);
  }

  /** Snapshot of filesystem + memory. Start a new sandbox from it with create({ template: id }). */
  async checkpoint(): Promise<string> {
    return (await this.sbx.createSnapshot()).snapshotId;
  }

  /** Paused sandboxes keep state and stop compute billing. Resume with E2BSandbox.connect(id). */
  async pause(): Promise<void> {
    await this.sbx.pause();
  }

  async kill(): Promise<void> {
    await this.sbx.kill();
  }
}

/** Relative paths resolve against the working dir, matching what `exec` sees. */
function abs(path: string): string {
  return path.startsWith("/") ? path : `${WORKDIR}/${path}`;
}
