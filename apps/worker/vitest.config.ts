import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Migrates the worker's test database once (used by the *.db.test.ts files).
    globalSetup: ["./test/global-setup.ts"],
  },
});
