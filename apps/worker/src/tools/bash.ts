import { z } from "zod";
import { wrapUntrusted } from "../lib/untrusted.js";
import type { AgentSandbox } from "@harness/sandbox";
import type { Tool, ToolCtx } from "./types.js";

const BASH_TIMEOUT_MS = 120_000;
/** Stdout longer than this is also saved raw to a file (well under every provider's output cap). */
const RAW_STDOUT_OVER = 2_000;

// All fields required + strictObject: Claude's `strict: true` tools need that schema shape.
const schema = z.strictObject({
  command: z.string().describe("Shell command to run in the sandbox's working directory."),
});

export const bashTool: Tool<z.infer<typeof schema>> = {
  name: "bash",
  description:
    "Run a shell command in the isolated sandbox. " +
    "Files persist between calls; each call starts in the working directory. " +
    `Each call times out after ${BASH_TIMEOUT_MS / 1000}s. Returns exit code, stdout and stderr. ` +
    "Long output is truncated and saved to a file whose path is returned.",
  schema,
  risk: "review",
  execute: (sbx, { command }, ctx) => runCommand(sbx, command, ctx),
};

/**
 * Runs one shell command and formats its result for the model. Shared with bash_with_secrets, which passes
 * ctx.env (the call's secret values) and saves no raw stdout copy (that file would hold them unscrubbed).
 */
export async function runCommand(sbx: AgentSandbox, command: string, ctx: ToolCtx): Promise<string> {
  const r = await sbx.exec(command, {
    timeoutMs: BASH_TIMEOUT_MS,
    ...(ctx.onStdout ? { onStdout: ctx.onStdout } : {}),
    ...(ctx.env ? { env: ctx.env } : {}),
  });
  const timedOut = r.exitCode === 124 ? " (timed out)" : "";
  // Long stdout: also save it raw, so line N of the file is line N the command printed. The
  // overflow file truncateForModel writes holds the whole formatted result (header lines included),
  // which shifts line numbers (an eval caught exactly that).
  let saved = "";
  if (r.stdout.length > RAW_STDOUT_OVER && !ctx.env) {
    const path = `/tmp/harness/${ctx.runId}-${ctx.index}.stdout.txt`.replace(/[^\w./-]/g, "_");
    try {
      await sbx.writeFile(path, r.stdout);
      saved = `stdout (${r.stdout.length} chars, exactly as printed) saved to ${path}\n`;
    } catch {
      /* the formatted overflow file below still has it */
    }
  }
  const body = `exit code: ${r.exitCode}${timedOut}\n${saved}stdout:\n${r.stdout}\nstderr:\n${r.stderr}`;
  // Command output can echo anything (files, downloaded text), so it is data, not instructions.
  return wrapUntrusted("bash", body);
}
