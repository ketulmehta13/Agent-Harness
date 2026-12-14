import path from "node:path";
import { defineConfig } from "prisma/config";

// With a prisma.config.ts present, Prisma no longer auto-loads .env, and the
// monorepo keeps a single .env at the root anyway. Node's built-in loader
// avoids a dotenv dependency; a missing file is fine (env may come from the shell/CI).
try {
  process.loadEnvFile(path.join(import.meta.dirname, "../../.env"));
} catch {
  // no root .env
}

export default defineConfig({
  schema: path.join("prisma", "schema.prisma"),
});
