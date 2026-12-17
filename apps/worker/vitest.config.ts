import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Migrates the worker's test database once (used by the *.db.test.ts files).
    globalSetup: ["./test/global-setup.ts"],
    // Workflow test files each start a Temporal test server and bundle workflows; run in parallel on a
    // loaded dev machine they starve each other and time out. One file at a time is slower but stable.
    fileParallelism: false,
    // Cold imports (Prisma client, workflow bundle) can take several seconds on the first test of a file.
    testTimeout: 20_000,
  },
});
