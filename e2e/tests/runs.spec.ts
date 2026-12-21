// The core loop through the UI: start a run, watch it finish, and the failure paths (model error -> Failed
// + Replay, cancel while running). Runs go through the real workflow and Docker sandbox; the model is scripted.
import { expect, register, startRun, test, waitForStatus } from "./fixtures.js";

test.describe("runs", () => {
  test("start a run from the dialog and read the answer", { tag: "@cross" }, async ({ page, signedIn }) => {
    await page.goto("/runs");
    await page.getByRole("button", { name: "New run" }).first().click();
    await page.getByLabel("Task").fill("Say hello");
    await page.getByRole("button", { name: "Start run" }).click();
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/);
    await expect(page.getByText("Completed", { exact: true }).first()).toBeVisible({ timeout: 45_000 });
    await expect(page.getByText("This is the E2E model's answer.")).toBeVisible();
    // The run is listed on the Runs page too.
    await page.goto("/runs");
    await expect(page.getByRole("cell", { name: /Say hello/ })).toBeVisible();
    expect(signedIn.email).toContain("@e2e.test");
  });

  test("the Start run button stays disabled without a task", async ({ page, signedIn: _ }) => {
    await page.goto("/runs");
    await page.getByRole("button", { name: "New run" }).first().click();
    await expect(page.getByRole("button", { name: "Start run" })).toBeDisabled();
  });

  test("a model error fails the run, shows the error, and Replay starts a new run", async ({ page, signedIn }) => {
    const runId = await startRun(signedIn, "[e2e:fail] break please");
    await waitForStatus(signedIn, runId, ["FAILED"]);
    await page.goto(`/runs/${runId}`);
    await expect(page.getByText("Failed", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Replay" }).click();
    await expect(page).not.toHaveURL(new RegExp(runId));
    await expect(page.getByText("Replay of")).toBeVisible();
  });

  test("cancel a run that is waiting", async ({ page, signedIn }) => {
    // Waiting for an approval keeps it active without any artificial delay in the mock model.
    const runId = await startRun(signedIn, "[e2e:approve] push it");
    await waitForStatus(signedIn, runId, ["WAITING_APPROVAL"]);
    await page.goto(`/runs/${runId}`);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("Cancelled", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  });

  test("commits from git_commit and from bash both lose the AI attribution lines", async ({ signedIn }) => {
    const runId = await startRun(signedIn, "[e2e:commit] commit something");
    const run = await waitForStatus(signedIn, runId, ["COMPLETED", "FAILED"]);
    const log = String(run.finalText);
    expect(log).toContain("feat: add the date tool");
    expect(log).toContain("fix: second line");
    expect(log).not.toMatch(/co-authored-by|generated with|claude-session/i);
    expect(log).not.toContain("🤖");
  });

  test("another user's run is not found", async ({ page, signedIn: _ }) => {
    const other = await register();
    const runId = await startRun(other, "private task");
    await page.goto(`/runs/${runId}`);
    // The page keeps asking for ~15 s first (the worker may not have written a new run yet).
    await expect(page.getByText(/not found/i).first()).toBeVisible({ timeout: 30_000 });
  });
});
