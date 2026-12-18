import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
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
  /** Desktop sandbox: virtual screen, window manager and Chromium, with VNC on the container's own loopback. */
  desktop?: boolean;
};

const DEFAULT_TIMEOUT_MS = 60_000;
const BASE_IMAGE = "python:3.12-slim";
/** python:3.12-slim + git, from packages/sandbox/docker/Dockerfile (pnpm sandbox:build). */
export const HARNESS_IMAGE = "harness-sandbox:latest";
/** HARNESS_IMAGE + Xvfb, fluxbox, x11vnc, socat, Chromium, from packages/sandbox/docker/desktop (pnpm sandbox:build:desktop). */
export const DESKTOP_IMAGE = "harness-desktop:latest";
/** Container label that marks a desktop sandbox; the live view refuses anything without it. */
const DESKTOP_LABEL = "harness.desktop=1";
const WORKDIR = "/workspace";

/**
 * Disposable Docker container for dev. Hardened: no network, no capabilities,
 * no privilege escalation, capped memory/cpu/pids. Not a security boundary on par
 * with a microVM (E2B), which is why prod uses E2B.
 */
/** `docker exec` argv. Env vars go as `-e NAME` only: docker takes each value from the CLI's own env. */
export function execArgs(id: string, cmd: string, secs: number, envNames: string[] = []): string[] {
  return ["exec", ...envNames.flatMap((n) => ["-e", n]), "-w", WORKDIR, id, "timeout", "-k", "5", String(secs), "sh", "-c", cmd];
}

export class LocalDockerSandbox implements AgentSandbox {
  private constructor(
    readonly id: string,
    private readonly image: string,
    private readonly desktop = false,
  ) {}

  static async create(opts: LocalDockerOptions = {}): Promise<LocalDockerSandbox> {
    const name = opts.name ?? `harness-${randomUUID().slice(0, 12)}`;
    // An explicit image wins: a fork starts from a snapshot image of a desktop or a plain sandbox.
    const image = opts.image ?? (opts.desktop ? DESKTOP_IMAGE : BASE_IMAGE);
    if (opts.name && (await isRunning(name))) return new LocalDockerSandbox(name, await imageOf(name), await hasDesktopLabel(name));
    const envArgs = Object.entries(opts.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
    await dockerOrThrow([
      "run", "-d", "--rm",
      "--name", name,
      "--label", "harness=1",
      ...(opts.desktop ? ["--label", DESKTOP_LABEL] : []),
      // Still --network none for a desktop: the live view reaches VNC through docker exec, not a port.
      "--network", opts.network ? "bridge" : "none",
      // A browser needs more room than a shell.
      "--memory", opts.memory ?? (opts.desktop ? "1536m" : "512m"),
      "--cpus", opts.cpus ?? "1",
      "--pids-limit", opts.desktop ? "1024" : "256",
      ...(opts.desktop ? ["--shm-size", "256m"] : []),
      "--security-opt", "no-new-privileges",
      "--cap-drop", "ALL",
      "-w", WORKDIR,
      ...envArgs,
      image,
      // Keep the container alive; commands come in via `docker exec`. The desktop image's start
      // script brings up the screen and VNC first, then sleeps the same way.
      ...(opts.desktop ? ["harness-desktop"] : ["sleep", "infinity"]),
    ]);
    return new LocalDockerSandbox(name, image, opts.desktop ?? false);
  }

  /**
   * Reattach by id (container name), e.g. after a worker restart. Fails if the container is gone.
   * A paused container (idle thread) is unpaused, like E2B's connect resumes a paused sandbox.
   */
  static async connect(id: string): Promise<LocalDockerSandbox> {
    if (!(await isRunning(id))) throw new Error(`Sandbox container ${id} is not running`);
    if (await isPaused(id)) await dockerOrThrow(["unpause", id]);
    return new LocalDockerSandbox(id, await imageOf(id), await hasDesktopLabel(id));
  }

  describe(): string {
    if (this.desktop) {
      return `Debian Linux container with Python 3.12, pip, git and a desktop: a 1280x800 screen on DISPLAY=:99 with Chromium (start it with chromium --no-sandbox). The user can watch the screen live and may take it over. Working directory ${WORKDIR}. There is no network access.`;
    }
    const tools = this.image === HARNESS_IMAGE ? "Python 3.12, pip and git" : "Python 3.12 and pip";
    return `Debian Linux container with ${tools}. Working directory ${WORKDIR}. There is no network access.`;
  }

  async exec(cmd: string, o: ExecOptions = {}): Promise<ExecResult> {
    const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const secs = Math.max(1, Math.ceil(timeoutMs / 1000));
    // `timeout` runs inside the container so the process tree there actually dies;
    // the host-side kill is a backstop in case docker exec itself hangs.
    return docker(execArgs(this.id, cmd, secs, Object.keys(o.env ?? {})), {
      ...(o.onStdout ? { onStdout: o.onStdout } : {}),
      ...(o.env ? { env: o.env } : {}),
      killAfterMs: timeoutMs + 10_000,
    });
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

  /** docker commit. A given name makes it idempotent: committing again just moves the same tag. */
  async checkpoint(name?: string): Promise<string> {
    const tag = `harness-snapshot:${(name ?? `${this.id}-${Date.now()}`).toLowerCase().replace(/[^a-z0-9_.-]/g, "-").slice(0, 120)}`;
    await dockerOrThrow(["commit", this.id, tag]);
    // The tag, not the image hash docker prints: a retried commit moves the tag, so the id stays valid.
    return tag;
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

async function isPaused(name: string): Promise<boolean> {
  const r = await docker(["inspect", "-f", "{{.State.Paused}}", name]);
  return r.exitCode === 0 && r.stdout.trim() === "true";
}

async function hasDesktopLabel(name: string): Promise<boolean> {
  const r = await docker(["inspect", "-f", '{{index .Config.Labels "harness.desktop"}}', name]);
  return r.exitCode === 0 && r.stdout.trim() === "1";
}

async function imageOf(name: string): Promise<string> {
  const r = await docker(["inspect", "-f", "{{.Config.Image}}", name]);
  return r.stdout.trim();
}

/** True when the container is a running desktop sandbox (has the desktop label). */
export async function isDesktopSandbox(id: string): Promise<boolean> {
  const r = await docker(["inspect", "-f", '{{index .Config.Labels "harness.desktop"}} {{.State.Running}}', id]);
  return r.exitCode === 0 && r.stdout.trim() === "1 true";
}

/**
 * A byte stream to the desktop's VNC server (127.0.0.1:5900 inside the container), over docker exec's
 * stdin/stdout. The container keeps --network none: nothing is published on the host.
 */
export function openVncStream(id: string): ChildProcessWithoutNullStreams {
  return spawn("docker", ["exec", "-i", id, "socat", "STDIO", "TCP:127.0.0.1:5900"], { shell: false, windowsHide: true });
}

/** True when a local image with this tag exists (no pull). */
export async function imageExists(image: string): Promise<boolean> {
  return (await docker(["image", "inspect", image])).exitCode === 0;
}

/** True when the docker CLI can reach a daemon. Used to skip integration tests. */
export async function dockerAvailable(): Promise<boolean> {
  try {
    return (await docker(["info", "--format", "{{.ServerVersion}}"])).exitCode === 0;
  } catch {
    return false;
  }
}
