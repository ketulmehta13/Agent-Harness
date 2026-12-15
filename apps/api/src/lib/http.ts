import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";

/** Thrown by handlers; Express 5 forwards rejected promises to errorHandler, so no try/catch needed. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new HttpError(404, `${what} not found`);
export const conflict = (message: string) => new HttpError(409, message);

/** One JSON error shape for every failure: { error, issues? }. Internal errors don't leak details. */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({ error: "invalid request", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  // express.json() parse errors carry a 4xx status.
  const status = (err as { status?: number }).status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    res.status(status).json({ error: (err as Error).message });
    return;
  }
  console.error("[api] unhandled error:", err);
  res.status(500).json({ error: "internal error" });
};
