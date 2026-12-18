// Turns one spoken (or typed) sentence into what the voice endpoint should do (feature 24). Plain rules, no LLM:
// an approval must never hinge on a model's reading of a sentence, and these few phrasings cover what people say.
// Anything that isn't an approval or a status question is a task for a new run.

export type VoiceIntent =
  | { kind: "start"; task: string }
  | { kind: "approve" | "deny"; n?: number }
  | { kind: "status" }
  | { kind: "empty" };

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5,
};
const NUM = `(\\d+|${Object.keys(NUMBERS).join("|")})`;
const APPROVE = "approve|allow|accept|confirm|yes";
const DENY = "deny|reject|decline|refuse|no";
// Whole sentence only: "approve" yes, "approve the budget report and send it" is a task.
const DECISION = new RegExp(`^(${APPROVE}|${DENY})(?:\\s+(?:it|that|this|the))?(?:\\s+(?:number|no\\.?|#))?(?:\\s*${NUM})?(?:\\s+one)?$`, "i");
// Speech-to-text writes "what is" as often as "what's": a status question must never become a task.
const STATUS =
  /^(?:status|(?:what(?:'s| is| are)|whats) (?:the )?(?:status|running|pending|waiting|going on)|(?:is |are )?(?:there )?any(?:thing)? (?:pending|waiting|running|approvals?|updates|news)(?: for me)?|what needs (?:my )?approval)$/i;
// "start a run to ...", "ask the agent to ...": the rest is the task.
const START = /^(?:please\s+)?(?:start (?:a )?(?:new )?run (?:to |that |for )?|run a task (?:to )?|(?:ask|tell|have) (?:the )?agent (?:to )?)/i;

export function parseVoiceCommand(raw: string): VoiceIntent {
  const text = raw
    .trim()
    // Wake words the assistant may pass along.
    .replace(/^(?:(?:hey|ok|okay)\s+)?jarvis\b[,.!:]?\s*/i, "")
    .replace(/[.!?]+$/, "")
    .trim();
  if (!text) return { kind: "empty" };
  const d = DECISION.exec(text);
  if (d) {
    const verb = d[1]!.toLowerCase();
    const kind = new RegExp(`^(?:${APPROVE})$`).test(verb) ? "approve" : "deny";
    const raw = d[2]?.toLowerCase();
    const n = raw === undefined ? undefined : (NUMBERS[raw] ?? Number(raw));
    return n === undefined ? { kind } : { kind, n };
  }
  if (STATUS.test(text)) return { kind: "status" };
  const task = text.replace(START, "").trim();
  return task ? { kind: "start", task } : { kind: "empty" };
}

/** Short and speakable: no markdown, no long blobs. */
export function speakable(text: string, max = 300): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, " (code) ")
    .replace(/[`*_#>|]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}
