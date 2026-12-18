import { spawn } from "node:child_process";
import type { ExecResult } from "./sandbox.js";

export type DockerRunOptions = {
  /** Written to the process's stdin, then stdin is closed. */
  stdin?: string;
  onStdout?: (s: string) => void;
  /** Host-side backstop: kill the docker CLI process after this long. */
  killAfterMs?: number;
  /** Added to the docker CLI's own env. With `docker exec -e NAME` (no value), docker reads the value from
   * here, so it never appears in the host's process list. */
  env?: Record<string, string>;
};

/**
 * Runs the docker CLI with an argv array. No shell on the host, so nothing in `args`
 * (including agent-written commands) is ever interpreted by a host shell.
 */
export function docker(args: string[], opts: DockerRunOptions = {}): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { shell: false, windowsHide: true, ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}) });
    let stdout = "";
    let stderr = "";
    let killedByUs = false;

    const timer =
      opts.killAfterMs !== undefined
        ? setTimeout(() => {
            killedByUs = true;
            child.kill("SIGKILL");
          }, opts.killAfterMs)
        : undefined;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      opts.onStdout?.(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      // 124 mirrors coreutils `timeout`, so callers see one exit code for "timed out".
      resolve({ stdout, stderr, exitCode: killedByUs ? 124 : (code ?? 1) });
    });

    if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

/** Like docker(), but throws on a non-zero exit. For harness-issued commands, not agent ones. */
export async function dockerOrThrow(args: string[], opts: DockerRunOptions = {}): Promise<string> {
  const r = await docker(args, opts);
  if (r.exitCode !== 0) {
    throw new Error(`docker ${args[0]} failed (exit ${r.exitCode}): ${r.stderr.trim() || r.stdout.trim()}`);
  }
  return r.stdout;
}
