// Settings: own LLM key (feature 15), daily budget (feature 5), theme; and workspace secrets (feature 17).
import { expect, test } from "./fixtures.js";

test.describe("settings", () => {
  test("save an own Groq key: only the last 4 characters come back", async ({ page, signedIn }) => {
    await page.goto("/settings");
    await page.getByLabel("Groq").fill("gsk_e2e_fake_key_1234");
    await page.locator("#llm-keys").getByRole("button", { name: "Save" }).first().click();
    await expect(page.getByText("••••1234")).toBeVisible();
    // The key itself is never sent back to the browser (rule 4).
    const me = await signedIn.call("GET", "/me/llm-keys");
    expect(JSON.stringify(me.body)).not.toContain("gsk_e2e_fake_key");
  });

  test("a too-short key can't be saved", async ({ page, signedIn: _ }) => {
    await page.goto("/settings");
    await page.getByLabel("Groq").fill("short");
    await expect(page.locator("#llm-keys").getByRole("button", { name: "Save" }).first()).toBeDisabled();
  });

  test("a $0 daily budget blocks new runs with the reason", async ({ page, signedIn }) => {
    await page.goto("/settings");
    await page.getByLabel("Daily budget (USD)").fill("0");
    await page.locator("#budget").getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/Daily budget set to/)).toBeVisible();

    await page.goto("/runs");
    await page.getByRole("button", { name: "New run" }).first().click();
    await page.getByLabel("Task").fill("over budget");
    await page.getByRole("button", { name: "Start run" }).click();
    await expect(page.getByText(/budget/i).first()).toBeVisible();
    await expect(page).toHaveURL(/\/runs$/);
    const r = await signedIn.call("POST", "/runs", { task: "over budget" });
    expect(r.status).toBe(402);
  });

  test("switch to the dark theme and back", { tag: "@cross" }, async ({ page, signedIn: _ }) => {
    await page.goto("/settings");
    await page.getByRole("tab", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.getByRole("tab", { name: "Light" }).click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
  });
});

test.describe("secrets vault", () => {
  test("add a secret: the value is never shown again; a bad name is refused", { tag: "@cross" }, async ({ page, signedIn }) => {
    await page.goto("/workspace");
    // The field upper-cases as you type; a leading digit is still invalid.
    await page.getByLabel("Name").fill("1BAD");
    await expect(page.getByText(/Start with a letter/)).toBeVisible();
    await page.getByLabel("Name").fill("E2E_TOKEN");
    await page.getByLabel("Value").fill("super-secret-value");
    await page.getByRole("button", { name: "Add" }).click();
    await expect(page.getByText("E2E_TOKEN").first()).toBeVisible();
    await expect(page.getByText("super-secret-value")).toHaveCount(0);
    const list = await signedIn.call("GET", "/secrets");
    expect(JSON.stringify(list.body)).not.toContain("super-secret-value");
  });
});
