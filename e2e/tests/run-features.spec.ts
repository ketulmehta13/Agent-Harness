// Features that live on the run page: files out (feature 11), helpers and the run tree (feature 22),
// fork (feature 13), save as skill (feature 21), messages from the agent (feature 1's send_to_user).
import { expect, register, startRun, test, waitForStatus } from "./fixtures.js";

test.describe("run page features", () => {
  test("a file the agent saves in ./outputs/ can be downloaded", async ({ page, signedIn }) => {
    const runId = await startRun(signedIn, "[e2e:files] write a report");
    await waitForStatus(signedIn, runId, ["COMPLETED"]);
    await page.goto(`/runs/${runId}`);
    await page.getByRole("tab", { name: "Files" }).click();
    const file = page.getByRole("button", { name: "Download report.txt" }).first();
    await expect(file).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent("download"), file.click()]);
    expect(download.suggestedFilename()).toBe("report.txt");
  });

  test("another user can't download a run's file", async ({ signedIn }) => {
    const runId = await startRun(signedIn, "[e2e:files] write a report");
    await waitForStatus(signedIn, runId, ["COMPLETED"]);
    const files = await signedIn.call<{ items: { id: string }[] }>("GET", `/runs/${runId}/files`);
    expect(files.body.items.length).toBeGreaterThan(0);
    const stranger = await register();
    const r = await stranger.call("GET", `/runs/${runId}/files/${files.body.items[0]!.id}`);
    expect(r.status).toBe(404);
  });

  test("helpers show in the run tree", async ({ page, signedIn }) => {
    const runId = await startRun(signedIn, "[e2e:helpers] split the work");
    const run = await waitForStatus(signedIn, runId, ["COMPLETED", "FAILED"]);
    expect(run.status).toBe("COMPLETED");
    await page.goto(`/runs/${runId}`);
    const tree = page.getByRole("region", { name: "Helpers" }).or(page.getByLabel("Helpers"));
    await expect(tree.first()).toBeVisible();
    await expect(page.getByText(/part one/i).first()).toBeVisible();
    await expect(page.getByText(/part two/i).first()).toBeVisible();
  });

  test("fork a finished run from an earlier step", async ({ page, signedIn }) => {
    const runId = await startRun(signedIn, "[e2e:files] write a report");
    await waitForStatus(signedIn, runId, ["COMPLETED"]);
    await page.goto(`/runs/${runId}`);
    await page.getByRole("button", { name: "Fork", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Fork this run" })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Fork", exact: true }).click();
    await expect(page).not.toHaveURL(new RegExp(`${runId}$`));
    await expect(page.getByText("Forked from").first()).toBeVisible();
  });

  test("forking someone else's run is refused", async ({ signedIn }) => {
    const other = await register();
    const runId = await startRun(other, "theirs");
    await waitForStatus(other, runId, ["COMPLETED"]);
    const r = await signedIn.call("POST", `/runs/${runId}/fork`, { fromStep: 1 });
    expect(r.status).toBe(404);
  });

  test("save a finished run as a skill", async ({ page, signedIn }) => {
    const runId = await startRun(signedIn, "Summarize the changelog for the release");
    await waitForStatus(signedIn, runId, ["COMPLETED"]);
    await page.goto(`/runs/${runId}`);
    await page.getByRole("button", { name: "Save as skill" }).click();
    const dialog = page.getByRole("dialog", { name: "Save as skill" });
    await expect(dialog.getByLabel("Playbook")).not.toBeEmpty();
    await dialog.getByLabel("Name").fill("changelog-summary");
    await dialog.getByRole("button", { name: /^Save/ }).click();
    await expect(page.getByText(/Saved skill changelog-summary/)).toBeVisible();
    const skills = await signedIn.call<{ items: { name: string }[] }>("GET", "/memory/skills");
    expect(skills.body.items.map((s) => s.name)).toContain("changelog-summary");
  });

  test("a message the agent sends lands in the inbox", async ({ page, signedIn }) => {
    await page.goto("/messages");
    await expect(page.getByText("No messages yet")).toBeVisible();
    const runId = await startRun(signedIn, "[e2e:send] tell me");
    await waitForStatus(signedIn, runId, ["COMPLETED"]);
    await page.reload();
    await expect(page.getByText("E2E note: the nightly check passed.")).toBeVisible();
  });
});
