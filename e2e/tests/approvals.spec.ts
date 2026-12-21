// Irreversible tools pause the run until a human decides (rule 8). git_push is irreversible.
import { expect, startRun, test, waitForStatus } from "./fixtures.js";

test.describe("approvals", () => {
  test("approve a pending action and the run finishes", { tag: "@cross" }, async ({ page, signedIn }) => {
    const runId = await startRun(signedIn, "[e2e:approve] push it");
    await waitForStatus(signedIn, runId, ["WAITING_APPROVAL"]);
    await page.goto(`/runs/${runId}`);
    await expect(page.getByText("The agent is waiting for your approval")).toBeVisible();
    await expect(page.getByText(/git_push/).first()).toBeVisible();
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByText("Completed", { exact: true }).first()).toBeVisible({ timeout: 45_000 });
    await expect(page.getByText(/Push step finished/)).toBeVisible();
  });

  test("reject a pending action: the tool never runs", async ({ page, signedIn }) => {
    const runId = await startRun(signedIn, "[e2e:approve] push it");
    await waitForStatus(signedIn, runId, ["WAITING_APPROVAL"]);
    await page.goto(`/runs/${runId}`);
    await page.getByRole("button", { name: "Reject" }).click();
    await expect(page.getByText("Completed", { exact: true }).first()).toBeVisible({ timeout: 45_000 });
    const run = await waitForStatus(signedIn, runId, ["COMPLETED"]);
    expect(String(run.finalText)).toMatch(/reject|denied|declined/i);
  });
});
