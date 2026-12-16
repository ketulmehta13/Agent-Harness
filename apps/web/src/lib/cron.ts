import cronstrue from "cronstrue";

const MACROS: Record<string, string> = {
  "@yearly": "Once a year, at midnight on January 1",
  "@annually": "Once a year, at midnight on January 1",
  "@monthly": "Once a month, at midnight on the 1st",
  "@weekly": "Once a week, at midnight on Sunday",
  "@daily": "Every day at midnight",
  "@hourly": "Every hour, on the hour",
};

/** Human-readable preview of a cron expression, or why it can't be read. Temporal validates for real. */
export function describeCron(expr: string): { ok: true; text: string } | { ok: false; error: string } {
  const e = expr.trim();
  if (!e) return { ok: false, error: "Enter a cron expression" };
  if (MACROS[e]) return { ok: true, text: MACROS[e] };
  const fields = e.split(/\s+/).length;
  if (fields < 5 || fields > 6) return { ok: false, error: "Use 5 fields: minute hour day-of-month month day-of-week" };
  try {
    return { ok: true, text: cronstrue.toString(e, { use24HourTimeFormat: true, throwExceptionOnParseError: true }) };
  } catch (err) {
    return { ok: false, error: String(err).replace(/^Error: /, "") };
  }
}

export function describeInterval(seconds: number): string {
  if (seconds % 86_400 === 0) return `Every ${seconds / 86_400 === 1 ? "day" : `${seconds / 86_400} days`}`;
  if (seconds % 3_600 === 0) return `Every ${seconds / 3_600 === 1 ? "hour" : `${seconds / 3_600} hours`}`;
  if (seconds % 60 === 0) return `Every ${seconds / 60 === 1 ? "minute" : `${seconds / 60} minutes`}`;
  return `Every ${seconds} seconds`;
}
