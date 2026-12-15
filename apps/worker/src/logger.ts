import type { RunEvent } from "@harness/shared";

const PREVIEW_CHARS = 600;

function preview(s: string): string {
  const oneLine = s.trimEnd();
  return oneLine.length > PREVIEW_CHARS ? `${oneLine.slice(0, PREVIEW_CHARS)}… (+${oneLine.length - PREVIEW_CHARS} chars)` : oneLine;
}

function indent(s: string): string {
  return s.replace(/^/gm, "    ");
}

/**
 * Human-readable console log of every RunEvent. Phase 5 replaces this sink with Redis pub/sub;
 * the loop doesn't change because it only knows `onEvent`.
 */
export function consoleLogger(opts: { stdout?: boolean } = {}): (e: RunEvent) => void {
  return (e) => {
    const t = new Date().toISOString().slice(11, 23);
    switch (e.type) {
      case "status":
        console.log(`[${t}] status   ${e.status}`);
        break;
      case "llm": {
        console.log(`[${t}] step ${e.step}   model replied${e.text ? `:\n${indent(preview(e.text))}` : ""}`);
        for (const c of e.toolCalls ?? []) {
          console.log(`[${t}] step ${e.step}   -> ${c.name} ${preview(JSON.stringify(c.input))}`);
        }
        break;
      }
      case "stdout":
        if (opts.stdout) process.stdout.write(e.chunk);
        break;
      case "tool_result":
        console.log(`[${t}] step ${e.step}   <- ${e.name} (${e.durationMs} ms)\n${indent(preview(e.output))}`);
        break;
      case "usage":
        console.log(
          `[${t}] usage    in=${e.tokensIn} out=${e.tokensOut} cost=$${e.costUsd.toFixed(4)}` +
            (e.cacheHitRate !== undefined ? ` cache=${Math.round(e.cacheHitRate * 100)}%` : ""),
        );
        break;
      case "approval_needed":
        console.log(`[${t}] approval ${e.approvalId}: ${e.action}`);
        break;
      case "message":
        console.log(`[${t}] message\n${indent(e.text)}`);
        break;
    }
  };
}
