import { randomUUID } from "node:crypto";
import { docker, dockerOrThrow } from "./docker-cli.js";
import type { AgentSandbox, ExecOptions, ExecResult } from "./sandbox.js";

export type LocalDockerOptions = {
  /**
   * Container name. Deterministic names (e.g. harness-<runId>) make create() idempotent:
   * a retried createSandbox activity reuses the container instead of starting a second one.
   */
  name?: string;
  image?: string;
  /** Default false: `--network none`. The allowlist proxy arrives with E2B (Phase 2). */
  network?: boolean;
  memory?: string;
  cpus?: string;
  /** Extra env for the container. Only pass secrets a tool actually needs. */
  env?: Record<string, string>;
};

const DEFAULT_TIMEOUT_MS = 60_000;
const WORKDIR = "/workspace";

/**
 * Disposable Docker container for dev. Hardened: no network, no capabilities,
 * no privilege escalation, capped memory/cpu/pids. Not a security boundary on par
 * with a microVM (E2B), which is why prod uses E2B.
 */
export class LocalDockerSandbox implements AgentSandbox {
  private constructor(readonly id: string) {}

  static async create(opts: LocalDockerOptions = {}): Promise<LocalDockerSandbox> {
    const name = opts.name ?? `harness-${randomUUID().slice(0, 12)}`;
    if (opts.name && (await isRunning(name))) return new LocalDockerSandbox(name);
    const envArgs = Object.entries(opts.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
    await dockerOrThrow([
      "run", "-d", "--rm",
      "--name", name,
      "--label", "harness=1",
      "--network", opts.network ? "bridge" : "none",
      "--memory", opts.memory ?? "512m",
      "--cpus", opts.cpus ?? "1",
      "--pids-limit", "256",
      "--security-opt", "no-new-privileges",
      "--cap-drop", "ALL",
      "-w", WORKDIR,
      ...envArgs,
      opts.image ?? "python:3.12-slim",
      // Keep the container alive; commands come in via `docker exec`.
      "sleep", "infinity",
    ]);
    return new LocalDockerSandbox(name);
  }

  /** Reattach by id (container name), e.g. after a worker restart. Fails if the container is gone. */
  static async connect(id: string): Promise<LocalDockerSandbox> {
    if (!(await isRunning(id))) throw new Error(`Sandbox container ${id} is not running`);
    return new LocalDockerSandbox(id);
  }

  describe(): string {
    return `Debian Linux container with Python 3.12 and pip. Working directory ${WORKDIR}. There is no network access.`;
  }

  async exec(cmd: string, o: ExecOptions = {}): Promise<ExecResult> {
    const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const secs = Math.max(1, Math.ceil(timeoutMs / 1000));
    // `timeout` runs inside the container so the process tree there actually dies;
    // the host-side kill is a backstop in case docker exec itself hangs.
    return docker(
      ["exec", "-w", WORKDIR, this.id, "timeout", "-k", "5", String(secs), "sh", "-c", cmd],
      { ...(o.onStdout ? { onStdout: o.onStdout } : {}), killAfterMs: timeoutMs + 10_000 },
    );
  }

  async readFile(path: string): Promise<string> {
    const r = await docker(["exec", "-w", WORKDIR, this.id, "cat", "--", path]);
    if (r.exitCode !== 0) throw new Error(`readFile ${path}: ${r.stderr.trim()}`);
    return r.stdout;
  }

  async writeFile(path: string, data: string): Promise<void> {
    // Content goes over stdin and the path as $1, so neither is parsed as shell syntax.
    const r = await docker(
      ["exec", "-i", "-w", WORKDIR, this.id, "sh", "-c", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "sh", path],
      { stdin: data },
    );
    if (r.exitCode !== 0) throw new Error(`writeFile ${path}: ${r.stderr.trim()}`);
  }

  async checkpoint(): Promise<string> {
    const tag = `harness-snapshot:${this.id}-${Date.now()}`;
    const out = await dockerOrThrow(["commit", this.id, tag]);
    return out.trim() || tag;
  }

  async pause(): Promise<void> {
    await dockerOrThrow(["pause", this.id]);
  }

  async kill(): Promise<void> {
    // Idempotent: removing an already-gone container is not an error for us.
    await docker(["rm", "-f", this.id]);
  }
}

async function isRunning(name: string): Promise<boolean> {
  const r = await docker(["inspect", "-f", "{{.State.Running}}", name]);
  return r.exitCode === 0 && r.stdout.trim() === "true";
}

/** True when the docker CLI can reach a daemon. Used to skip integration tests. */
export async function dockerAvailable(): Promise<boolean> {
  try {
    return (await docker(["info", "--format", "{{.ServerVersion}}"])).exitCode === 0;
  } catch {
    return false;
  }
}
