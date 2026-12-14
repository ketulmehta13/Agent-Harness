import { defineConfig } from "vitest/config";

// Each workspace package with tests becomes its own Vitest project.
export default defineConfig({
  test: {
    projects: ["packages/*", "apps/*", "evals"],
  },
});
