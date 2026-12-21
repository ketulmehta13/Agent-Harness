// Teams and roles (feature 16): invite through the UI, join from the link, and what each role may do.
import { expect, register, setActiveWorkspace, signIn, startRun, teamWithMember, test, waitForStatus } from "./fixtures.js";

test.describe("teams and roles", () => {
  test("the owner invites a teammate who joins from the link", { tag: "@cross" }, async ({ page, browser, signedIn: owner }) => {
    const mate = await register();
    const ws = await owner.call<{ id: string }>("POST", "/workspaces", { name: "E2E Team" });
    await setActiveWorkspace(page, ws.body.id);
    await page.goto("/workspace");
    await page.getByLabel("Email").fill(mate.email);
    await page.getByRole("button", { name: "Make link" }).click();
    const link = page.getByText(/\/invite\/[A-Za-z0-9_-]+/).first();
    await expect(link).toBeVisible();
    const url = (await link.textContent())!.match(/\/invite\/[A-Za-z0-9_-]+/)![0];

    const ctx = await browser.newContext();
    const matePage = await ctx.newPage();
    await signIn(matePage, mate);
    await matePage.goto(url);
    await matePage.getByRole("button", { name: "Join E2E Team" }).click();
    await expect(matePage).toHaveURL(/\/runs$/);
    const list = await mate.call<{ items: { id: string }[] }>("GET", "/workspaces");
    expect(list.body.items.map((w) => w.id)).toContain(ws.body.id);
    await ctx.close();
  });

  test("an invite for another email can't be accepted by this account", async ({ page, signedIn: owner }) => {
    const ws = await owner.call<{ id: string }>("POST", "/workspaces", { name: "E2E Team" });
    const inv = await owner.call<{ url: string }>("POST", `/workspaces/${ws.body.id}/invites`, { email: "someone-else@e2e.test", role: "member" });
    const stranger = await register();
    await signIn(page, stranger);
    await page.goto(new URL(inv.body.url).pathname);
    await expect(page.getByText(/It's for someone-else@e2e.test/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Join/ })).toHaveCount(0);
  });

  test("a bad invite link explains itself", async ({ page, signedIn: _ }) => {
    await page.goto("/invite/not-a-real-token");
    await expect(page.getByText("This invite link isn't valid. Ask for a new one.")).toBeVisible();
  });

  test("a viewer sees a pending approval but can't decide it or start runs", async ({ page, api: owner }) => {
    const viewer = await register();
    const ws = await teamWithMember(owner, viewer, "viewer");
    const runId = await startRun(owner, "[e2e:approve] push it", { workspaceId: ws });
    await waitForStatus(owner, runId, ["WAITING_APPROVAL"]);

    await signIn(page, viewer);
    await setActiveWorkspace(page, ws);
    await page.goto(`/runs/${runId}`);
    await expect(page.getByText(/Waiting for an approver/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
    // The API refuses too, whatever the UI shows.
    const denied = await viewer.call("POST", "/runs", { task: "nope" }, { "x-workspace-id": ws });
    expect(denied.status).toBe(403);
    await page.goto("/runs");
    await expect(page.getByRole("button", { name: "New run" })).toHaveCount(0);
    // Clean up: the owner cancels, so the run doesn't wait for the approval timeout.
    await owner.call("POST", `/runs/${runId}/cancel`, undefined, { "x-workspace-id": ws });
  });

  test("an approver in the team approves the owner's run", async ({ page, api: owner }) => {
    const approver = await register();
    const ws = await teamWithMember(owner, approver, "approver");
    const runId = await startRun(owner, "[e2e:approve] push it", { workspaceId: ws });
    await waitForStatus(owner, runId, ["WAITING_APPROVAL"]);
    await signIn(page, approver);
    await setActiveWorkspace(page, ws);
    await page.goto(`/runs/${runId}`);
    await page.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByText("Completed", { exact: true }).first()).toBeVisible({ timeout: 45_000 });
  });
});
