// Browser tests against the whole stack: real API, worker, Temporal and Docker sandbox; only the model is
// a local script (mock-llm.ts). `pnpm e2e` from the repo root; needs Docker, Postgres and Redis up.
//
// Tiers: Chromium runs every test (the accuracy check). Firefox, WebKit and the two phones run only the
// tests tagged @cross (layout, forms, theme, live stream, approvals, mobile nav). All projects run at once.
import { defineConfig, devices } from "@playwright/test";
import { API_URL, WEB_URL } from "./env.js";

const CI = Boolean(process.env.CI);
const cross = /@cross/;

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  workers: CI ? 4 : "75%",
  // No retries: a flaky test must fail loudly, not pass on its second try.
  retries: 0,
  forbidOnly: CI,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["dot"], ["html", { open: "never" }]],
  use: {
    baseURL: WEB_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", grep: cross, use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", grep: cross, use: { ...devices["Desktop Safari"] } },
    { name: "mobile-chrome", grep: cross, use: { ...devices["Pixel 7"] } },
    { name: "mobile-safari", grep: cross, use: { ...devices["iPhone 14"] } },
  ],
  // Reused when already up: start `pnpm --filter @harness/e2e stack` and `... web` once to skip startup between runs.
  webServer: [
    { command: "npx tsx stack.ts", url: `${API_URL}/health/ready`, timeout: 300_000, reuseExistingServer: true },
    // Production build (next start), rebuilt only when the web app's source changed since the last build.
    { command: "npx tsx web.ts", url: `${WEB_URL}/login`, timeout: 600_000, reuseExistingServer: true },
  ],
});
