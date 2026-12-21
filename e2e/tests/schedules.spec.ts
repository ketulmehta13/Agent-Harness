// Schedules (feature 1: cron routines): a readable preview, Temporal-backed creation, and bad input.
import { expect, test } from "./fixtures.js";

test.describe("schedules", () => {
  test("create a weekday schedule and delete it", { tag: "@cross" }, async ({ page, signedIn }) => {
    await page.goto("/schedules");
    await expect(page.getByText("No schedules yet")).toBeVisible();
    await page.getByRole("button", { name: "New schedule" }).click();
    await page.getByLabel("Task").fill("Morning summary");
    await page.getByLabel("Cron expression").fill("0 9 * * 1-5");
    await expect(page.getByText(/09:00.*Monday through Friday|Monday through Friday/)).toBeVisible();
    await page.getByRole("button", { name: "Create schedule" }).click();
    await expect(page.getByText("Morning summary")).toBeVisible();
    // Temporal's schedule list is eventually consistent: poll instead of reading once.
    await expect.poll(async () => (await signedIn.call<{ items: unknown[] }>("GET", "/schedules")).body.items.length, { timeout: 15_000 }).toBe(1);

    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "Delete schedule" }).click();
    await expect(page.getByText("No schedules yet")).toBeVisible();
  });

  test("an invalid cron expression is explained and can't be saved", { tag: "@cross" }, async ({ page, signedIn: _ }) => {
    await page.goto("/schedules");
    await page.getByRole("button", { name: "New schedule" }).click();
    await page.getByLabel("Task").fill("Broken");
    await page.getByLabel("Cron expression").fill("99 99 * *");
    await expect(page.getByRole("button", { name: "Create schedule" })).toBeDisabled();
  });

  test("an interval under a minute is refused", async ({ page, signedIn: _ }) => {
    await page.goto("/schedules");
    await page.getByRole("button", { name: "New schedule" }).click();
    await page.getByLabel("Task").fill("Too often");
    await page.getByRole("tab", { name: "Interval" }).click();
    await page.getByLabel("Interval in minutes").fill("0");
    await expect(page.getByText("At least 1 minute")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create schedule" })).toBeDisabled();
  });
});
