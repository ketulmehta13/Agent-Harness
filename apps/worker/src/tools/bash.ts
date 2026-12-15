import { z } from "zod";
import { wrapUntrusted } from "../lib/untrusted.js";
import type { Tool } from "./types.js";

const BASH_TIMEOUT_MS = 120_000;

// All fields required + strictObject: Claude's `strict: true` tools need that schema shape.
const schema = z.strictObject({
  command: z.string().describe("Shell command to run with `sh -c` in /workspace."),
});

export const bashTool: Tool<z.infer<typeof schema>> = {
  name: "bash",
  description:
    "Run a shell command in the isolated sandbox (Debian, Python 3.12, no network). " +
    "Working directory is /workspace and files persist between calls. " +
    `Each call times out after ${BASH_TIMEOUT_MS / 1000}s. Returns exit code, stdout and stderr. ` +
    "Long output is truncated and saved to a file whose path is returned.",
  schema,
  risk: "review",
  async execute(sbx, { command }, ctx) {
    const r = await sbx.exec(command, {
      timeoutMs: BASH_TIMEOUT_MS,
      ...(ctx.onStdout ? { onStdout: ctx.onStdout } : {}),
    });
    const timedOut = r.exitCode === 124 ? " (timed out)" : "";
    const body = `exit code: ${r.exitCode}${timedOut}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`;
    // Command output can echo anything (files, downloaded text), so it is data, not instructions.
    return wrapUntrusted("bash", body);
  },
};
