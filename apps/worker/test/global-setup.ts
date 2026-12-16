// Brings the worker's test database up to the current schema before the worker tests run.
// Needs Postgres from `docker compose up -d`. `migrate deploy` creates the database if it's missing.
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WORKER_TEST_DATABASE_URL } from "./db-url.js";

export default function setup() {
  const dbPackage = fileURLToPath(new URL("../../../packages/db", import.meta.url));
  execSync("npx prisma migrate deploy", {
    cwd: dbPackage,
    env: { ...process.env, DATABASE_URL: WORKER_TEST_DATABASE_URL },
    stdio: "pipe",
  });
}
