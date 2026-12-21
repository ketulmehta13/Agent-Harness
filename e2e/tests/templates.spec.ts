// Templates gallery (feature 9) and the owner's git rule: whatever the model writes, a commit made in a
// template run carries no AI attribution (git_commit strips it, the commit-msg hook strips it from bash).
import { expect, test, waitForStatus } from "./fixtures.js";

test.describe("templates", () => {
  test("a template run's commits carry no AI attribution", async ({ page, signedIn }) => {
    await page.goto("/templates");
    await page.getByRole("button", { name: /Write and test a Python script/ }).click();
    // The marker picks the mock model's commit script; it tries to add Co-Authored-By and a robot footer.
    await page.getByLabel("What should it do?").fill("[e2e:commit] sort dates");
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/);
    const runId = page.url().split("/").pop()!;
    const run = await waitForStatus(signedIn, runId, ["COMPLETED", "FAILED"]);
    expect(run.status).toBe("COMPLETED");
    expect(run.templateId).toBeTruthy();

    // The answer quotes `git log` from inside the sandbox. This template offers bash only, so the commit
    // was made from bash and the commit-msg hook had to clean it.
    const log = String(run.finalText);
    expect(log).toContain("feat: add the date tool");
    expect(log).not.toMatch(/co-authored-by/i);
    expect(log).not.toMatch(/generated with/i);
    expect(log).not.toContain("🤖");
    await expect(page.getByText("Completed", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/feat: add the date tool/).first()).toBeVisible();
  });

  test("a required field left empty blocks the run with a message", { tag: "@cross" }, async ({ page, signedIn: _ }) => {
    await page.goto("/templates");
    await page.getByRole("button", { name: /Write and test a Python script/ }).click();
    await page.getByLabel("What should it do?").fill("");
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.getByLabel("What should it do?")).toHaveAttribute("aria-invalid", "true");
    await expect(page).toHaveURL(/\/templates$/);
  });

  test("create a custom template and see it in the gallery", async ({ page, signedIn: _ }) => {
    await page.goto("/templates");
    await page.getByRole("button", { name: /New template/ }).click();
    await page.getByLabel("Title").fill("E2E custom template");
    await page.getByLabel("Task").fill("Say hello to {{name}}");
    await page.getByRole("button", { name: /^(Create|Save)/ }).click();
    await expect(page.getByRole("button", { name: /E2E custom template/ })).toBeVisible();
  });
});
