import type { AgentSandbox } from "@harness/sandbox";

/** Harness rule 6: the model never sees more than this many characters of one tool output. */
export const MAX_TOOL_OUTPUT_CHARS = 10_000;

const HEAD_CHARS = 6_000;
const TAIL_CHARS = 3_000;

/**
 * Short output passes through. Long output is saved in full to a file inside the sandbox
 * and the model gets the head, the tail, and the path, so it can grep/sed the rest itself.
 * Head + tail because errors usually show up at the end, context at the start.
 */
export async function truncateForModel(
  sbx: AgentSandbox,
  output: string,
  fileKey: string,
): Promise<string> {
  if (output.length <= MAX_TOOL_OUTPUT_CHARS) return output;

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
