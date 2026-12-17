// HEALTH_PORT=8081 starts GET /health for container health checks: 200 while the worker polls Temporal,
// 503 otherwise (starting, draining, stopped, failed). Off when HEALTH_PORT is unset (local dev).
import { createServer, type Server } from "node:http";

export function startHealthServer(port: number, state: () => string): Server {
  const server = createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/health") {
      res.writeHead(404).end();
      return;
    }
    const s = state();
    res.writeHead(s === "RUNNING" ? 200 : 503, { "Content-Type": "application/json" }).end(JSON.stringify({ ok: s === "RUNNING", state: s }));
  });
  // Listens on all interfaces inside the container; compose doesn't publish this port to the host.
  server.listen(port);
  return server;
}

export function healthPortFromEnv(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.HEALTH_PORT?.trim();
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > 65_535) throw new Error("HEALTH_PORT must be a port number");
  return n;
}
