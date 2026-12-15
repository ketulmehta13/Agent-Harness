// Brings the test database (harness_test, next to the dev one) up to the current schema.
// Needs Postgres from `docker compose up -d`. `migrate deploy` creates the database if it's missing.
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { TEST_DATABASE_URL } from "./db-url.js";

export default function setup() {
  const dbPackage = fileURLToPath(new URL("../../../packages/db", import.meta.url));
  execSync("npx prisma migrate deploy", {
    cwd: dbPackage,
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "pipe",
  });
}
