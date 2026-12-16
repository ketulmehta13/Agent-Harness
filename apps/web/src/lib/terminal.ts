// Terminal text for a run: each bash call as "$ command", then its output. Saved calls show their
// recorded output; a call still running shows the stdout streamed so far for its step.
import { unwrapUntrusted } from "./format";
import type { TimelineItem } from "./timeline";

export function terminalText(items: TimelineItem[], liveStdout: Record<number, string>): string {
  let out = "";
  for (const it of items) {
    if (it.kind !== "tool" || it.name !== "bash") continue;
    const cmd = (it.input as { command?: unknown } | undefined)?.command;
    out += `\x1b[1;34m$\x1b[0m ${typeof cmd === "string" ? cmd : ""}\n`;
    out += it.output !== undefined ? prettyBash(unwrapUntrusted(it.output)) : (liveStdout[it.step] ?? "");
  }
  return out;
}

// The bash tool reports "exit code: N\n[note]stdout:\n...\nstderr:\n..." for the model. A terminal
// shows stdout as is, stderr in red, and the exit code only when the command failed.
const BASH = /^exit code: (-?\d+)([^\n]*)\n([\s\S]*?)stdout:\n([\s\S]*)\nstderr:\n([\s\S]*)$/;
export function prettyBash(output: string): string {
  const m = BASH.exec(output);
  if (!m) return `${output.trimEnd()}\n`;
  const [, code, timedOut, note, stdout, stderr] = m as unknown as [string, string, string, string, string, string];
  let s = stdout.trimEnd() ? `${stdout.trimEnd()}\n` : "";
  if (stderr.trimEnd()) s += `\x1b[31m${stderr.trimEnd()}\x1b[0m\n`;
  if (note.trim()) s += `\x1b[2m${note.trim()}\x1b[0m\n`;
  if (code !== "0" || timedOut.trim()) s += `\x1b[33m[exit ${code}${timedOut}]\x1b[0m\n`;
  return s;
}
