import type { RequestHandler, Response } from "express";
import { HttpError } from "./http.js";
import type { TokenSigner } from "./jwt.js";

/**
 * CORS for the dashboard only (one exact origin, no wildcard). Auth uses a bearer header, not
 * cookies, so credentials mode isn't needed. A small handler instead of the `cors` package.
 */
export function cors(origin: string): RequestHandler {
  return (req, res, next) => {
    res.vary("Origin");
    if (req.headers.origin === origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Workspace-Id");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  };
}

/**
 * Requires a valid JWT and stores its user id in res.locals. The token comes from
 * `Authorization: Bearer ...`; only the SSE stream also accepts `?access_token=`, because the
 * browser's EventSource can't send headers. (URLs can end up in logs, so nothing else allows it.)
 */
export function requireAuth(tokens: TokenSigner): RequestHandler {
  return async (req, res, next) => {
    const header = req.headers.authorization;
    let token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
    if (!token && req.method === "GET" && req.path.endsWith("/stream") && typeof req.query.access_token === "string") {
      token = req.query.access_token;
    }
    const userId = token ? await tokens.verify(token) : null;
    if (!userId) throw new HttpError(401, "missing or invalid token");
    res.locals.userId = userId;
    next();
  };
}

/** The authenticated user's id (set by requireAuth). */
export const userId = (res: Response): string => res.locals.userId as string;
