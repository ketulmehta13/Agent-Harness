// Serves the dashboard for the E2E suite: a production build (next start), built only when the web app's
// source is newer than the last build, so repeated runs skip the 1-2 minute `next build`.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { API_URL, WEB_PORT } from "./env.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const web = join(root, "apps/web");
const DIST = ".next-e2e";
const env = { ...process.env, NEXT_PUBLIC_API_URL: API_URL, NEXT_DIST_DIR: DIST };

/** Newest modification time under these paths (files only; node_modules and build output skipped). */
function newest(paths: string[]): number {
  let max = 0;
  const walk = (p: string) => {
    const s = statSync(p);
    if (s.isDirectory()) {
      for (const name of readdirSync(p)) if (name !== "node_modules" && !name.startsWith(".next")) walk(join(p, name));
    } else max = Math.max(max, s.mtimeMs);
  };
  for (const p of paths) if (existsSync(p)) walk(p);
  return max;
}

const buildId = join(web, DIST, "BUILD_ID");
const sources = [join(web, "src"), join(web, "public"), join(web, "next.config.ts"), join(web, "package.json"), join(root, "packages/shared/src")];
if (!existsSync(buildId) || newest(sources) > statSync(buildId).mtimeMs) {
  console.log("[web] building (source changed since the last E2E build)");
  const r = spawnSync("pnpm", ["exec", "next", "build"], { cwd: web, env, stdio: "inherit", shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
} else console.log("[web] build is current, skipping next build");

const server = spawn("pnpm", ["exec", "next", "start", "--port", String(WEB_PORT)], { cwd: web, env, stdio: "inherit", shell: true });
server.on("exit", (code) => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => server.kill(sig));
