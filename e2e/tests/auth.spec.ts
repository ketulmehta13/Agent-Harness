import { randomUUID } from "node:crypto";
import { expect, PASSWORD, register, test } from "./fixtures.js";

test.describe("sign up and sign in", () => {
  test("a new user registers and lands on an empty Runs page", async ({ page }) => {
    await page.goto("/register");
    await page.getByLabel("Email").fill(`new-${randomUUID().slice(0, 8)}@e2e.test`);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/runs$/);
    await expect(page.getByText("No runs yet")).toBeVisible();
  });

  test("an existing user signs in", { tag: "@cross" }, async ({ page }) => {
    const api = await register();
    await page.goto("/login");
    await page.getByLabel("Email").fill(api.email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/runs$/);
  });

  test("a wrong password shows an error and stays on the login page", { tag: "@cross" }, async ({ page }) => {
    const api = await register();
    await page.goto("/login");
    await page.getByLabel("Email").fill(api.email);
    await page.getByLabel("Password", { exact: true }).fill("wrong-password-1");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.locator("form").getByRole("alert")).toBeVisible(); // scoped: Next's route announcer is role=alert too
    await expect(page).toHaveURL(/\/login/);
  });

  test("registering an email that is taken shows an error", async ({ page }) => {
    const api = await register();
    await page.goto("/register");
    await page.getByLabel("Email").fill(api.email);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.locator("form").getByRole("alert")).toBeVisible(); // scoped: Next's route announcer is role=alert too
  });

  test("a signed-out visitor is sent to the login page", async ({ page }) => {
    await page.goto("/runs");
    await expect(page).toHaveURL(/\/login/);
  });
});
