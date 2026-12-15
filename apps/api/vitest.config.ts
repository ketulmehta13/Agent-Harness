import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Migrates the test database once before any API test runs.
    globalSetup: ["./test/global-setup.ts"],
    // The test files share one database and truncate it between tests, so they run one at a time.
    fileParallelism: false,
  },
});
