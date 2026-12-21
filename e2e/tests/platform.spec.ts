// Platform pieces without much UI: the landing page, health checks (feature 6, deployment), GitHub webhook
// signatures (feature 2), CORS (dashboard origin only), and that the browser never receives a key.
import { API_URL, WEB_URL } from "../env.js";
import { expect, openNav, test } from "./fixtures.js";

test.describe("platform", () => {
  test("the landing page opens in the light theme and links to sign in", { tag: "@cross" }, async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await expect(page.getByRole("link", { name: /Get started|Start free|Create account/i }).first()).toBeVisible();
  });

  test("the main navigation reaches every section (sheet menu on phones)", { tag: "@cross" }, async ({ page, signedIn: _ }) => {
    await page.goto("/runs");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    for (const [name, path] of [["Memory", "/memory"], ["Schedules", "/schedules"], ["Settings", "/settings"]] as const) {
      await openNav(page);
      await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
  });

  test("health and readiness answer", async ({ request }) => {
    expect((await request.get(`${API_URL}/health`)).status()).toBe(200);
    const ready = await request.get(`${API_URL}/health/ready`);
    expect(ready.status()).toBe(200);
  });

  test("an unsigned GitHub webhook is refused", async ({ request }) => {
    const r = await request.post(`${API_URL}/webhooks/github`, {
      headers: { "x-github-event": "issues", "x-hub-signature-256": "sha256=deadbeef", "content-type": "application/json" },
      data: { action: "opened" },
    });
    // 503 when no secret is configured (as in this stack), 401 with a secret and a bad signature: never accepted.
    expect([401, 503]).toContain(r.status());
  });

  test("the API answers CORS only for the dashboard's origin", async ({ request }) => {
    const ok = await request.fetch(`${API_URL}/health`, { method: "OPTIONS", headers: { origin: WEB_URL, "access-control-request-method": "GET" } });
    expect(ok.headers()["access-control-allow-origin"]).toBe(WEB_URL);
    const bad = await request.fetch(`${API_URL}/health`, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "GET" } });
    expect(bad.headers()["access-control-allow-origin"]).toBeUndefined();
  });

  test("the integrations status never contains a key", async ({ signedIn }) => {
    const me = await signedIn.call("GET", "/me");
    expect(JSON.stringify(me.body)).not.toContain("e2e-not-a-real-key");
  });

  test("an expired or forged token signs the user out", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("harness.session", JSON.stringify({ token: "forged.token.value", email: "x@e2e.test" })));
    await page.goto("/runs");
    await expect(page).toHaveURL(/\/login/);
  });
});
