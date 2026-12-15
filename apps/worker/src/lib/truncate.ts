import type { AgentSandbox } from "@harness/sandbox";

/** Harness rule 6: the model never sees more than this many characters of one tool output (default cap). */
export const MAX_TOOL_OUTPUT_CHARS = 10_000;

/**
 * Short output passes through. Long output is saved in full to a file inside the sandbox
 * and the model gets the head, the tail, and the path, so it can grep/sed the rest itself.
 * Head + tail because errors usually show up at the end, context at the start.
 */
export async function truncateForModel(
  sbx: AgentSandbox,
  output: string,
  fileKey: string,
  /** Lower it for small-context providers (Groq free tier rejects any request over 8K tokens). Never above the rule-6 cap. */
  maxChars: number = MAX_TOOL_OUTPUT_CHARS,
): Promise<string> {
  const limit = Math.min(maxChars, MAX_TOOL_OUTPUT_CHARS);
  if (output.length <= limit) return output;
  // 60% head, 30% tail; the remaining ~10% leaves room for the note in the middle.
  const HEAD_CHARS = Math.floor(limit * 0.6);
  const TAIL_CHARS = Math.floor(limit * 0.3);

  const path = `/tmp/harness/${fileKey.replace(/[^\w.-]/g, "_")}.txt`;
  let where: string;
  try {
    await sbx.writeFile(path, output);
    where = `Full output (${output.length} chars) saved to ${path} in the sandbox.`;
  } catch {
    where = `Full output was ${output.length} chars (could not be saved).`;
  }

  const omitted = output.length - HEAD_CHARS - TAIL_CHARS;
  return (
    output.slice(0, HEAD_CHARS) +
    `\n\n[... ${omitted} chars omitted. ${where} ...]\n\n` +
    output.slice(-TAIL_CHARS)
  );
}
