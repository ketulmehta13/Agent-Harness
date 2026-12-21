// Memory editor (feature 14) and skills (feature 21's save-as-skill lands here too).
import { expect, test } from "./fixtures.js";

test.describe("memory", () => {
  test("add, edit and delete a fact", { tag: "@cross" }, async ({ page, signedIn }) => {
    await page.goto("/memory");
    await page.getByLabel("New fact").fill("Prefers short answers.");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText("Prefers short answers.")).toBeVisible();

    await page.getByRole("button", { name: "Edit" }).first().click();
    await page.getByLabel("Edit text").fill("Prefers bullet points.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Prefers bullet points.")).toBeVisible();

    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "Delete" }).first().click();
    await expect(page.getByText("Prefers bullet points.")).toHaveCount(0);
    const facts = await signedIn.call<{ items: unknown[] }>("GET", "/memory/facts");
    expect(facts.body.items).toHaveLength(0);
  });

  test("an empty fact can't be added", async ({ page, signedIn: _ }) => {
    await page.goto("/memory");
    await page.getByLabel("New fact").fill("   ");
    await expect(page.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
  });

  test("write a skill by hand; a bad name is refused", async ({ page, signedIn: _ }) => {
    await page.goto("/memory");
    await page.getByRole("tab", { name: "Skills" }).click();
    await page.getByRole("button", { name: /New skill/ }).click();
    await page.getByLabel("Name").fill("Bad Name!");
    await page.getByLabel("Description").fill("How to write release notes");
    await page.getByLabel("Playbook").fill("1. Read the log.\n2. Group by type.");
    await expect(page.getByRole("button", { name: /^(Save|Create)/ })).toBeDisabled();
    await page.getByLabel("Name").fill("release-notes");
    await page.getByRole("button", { name: /^(Save|Create)/ }).click();
    await expect(page.getByText("release-notes").first()).toBeVisible();
  });
});
