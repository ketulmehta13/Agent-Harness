// Agents and the marketplace (feature 20), MCP connectors (feature 10), voice (feature 24), audit log (feature 18).
import { expect, register, signIn, test } from "./fixtures.js";

test.describe("agents and marketplace", () => {
  test("create an agent, publish it, and another user copies it", async ({ page, browser, signedIn }) => {
    await page.goto("/agents");
    // The header and the empty state both offer the button.
    await page.getByRole("button", { name: "New agent" }).first().click();
    // "Name" also labels the git identity name further down the sheet.
    await page.locator("#agent-name").fill("E2E reviewer");
    await page.getByLabel("System prompt").fill("Review code carefully.");
    await page.getByRole("button", { name: "Create agent" }).click();
    await expect(page.getByText("E2E reviewer").first()).toBeVisible();

    const agents = await signedIn.call<{ items: { id: string }[] }>("GET", "/agents");
    const agentId = agents.body.items[0]!.id;
    const pub = await signedIn.call("POST", "/marketplace", { kind: "agent", sourceId: agentId, version: "1.0.0", description: "Careful code review" });
    expect(pub.status).toBe(201);

    const buyer = await register();
    const ctx = await browser.newContext();
    const p2 = await ctx.newPage();
    await signIn(p2, buyer);
    await p2.goto("/marketplace");
    await p2.getByText("E2E reviewer").first().click();
    await p2.getByRole("button", { name: "Copy to workspace" }).click();
    await expect(p2.getByText(/Copied into/)).toBeVisible();
    const copied = await buyer.call<{ items: { name: string }[] }>("GET", "/agents");
    expect(copied.body.items.map((a) => a.name)).toContain("E2E reviewer");
    await ctx.close();
  });

  test("an agent needs a name", async ({ page, signedIn: _ }) => {
    await page.goto("/agents");
    await page.getByRole("button", { name: "New agent" }).first().click();
    await expect(page.getByRole("button", { name: "Create agent" })).toBeDisabled();
  });

  test("publishing someone else's agent is refused", async ({ signedIn }) => {
    const other = await register();
    const a = await other.call<{ id: string }>("POST", "/agents", { name: "theirs", systemPrompt: "x", tools: ["bash"], maxSteps: 5, allowOut: [] });
    const r = await signedIn.call("POST", "/marketplace", { kind: "agent", sourceId: a.body.id, version: "1.0.0", description: "stolen" });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  });
});

test.describe("connectors", () => {
  test("add a connector; a plain-http URL is refused", async ({ page, signedIn }) => {
    await page.goto("/connectors");
    await page.getByRole("button", { name: "Add connector" }).click();
    await page.getByLabel("Name").fill("docs");
    await page.getByLabel("Server URL").fill("http://insecure.example.com/mcp");
    await page.getByRole("button", { name: "Add connector" }).last().click();
    await expect(page.getByText(/https/i).first()).toBeVisible();
    const none = await signedIn.call<{ items: unknown[] }>("GET", "/connectors");
    expect(none.body.items).toHaveLength(0);

    await page.getByLabel("Server URL").fill("https://mcp.example.com/mcp");
    await page.getByRole("button", { name: "Add connector" }).last().click();
    // The saved card's own toggle, not getByText("docs"): that also matches the sheet's "mcp__docs__tool" hint.
    await expect(page.getByText("Connector added")).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Enable docs" })).toBeVisible();
    const one = await signedIn.call<{ items: unknown[] }>("GET", "/connectors");
    expect(one.body.items).toHaveLength(1);
  });
});

test.describe("voice", () => {
  test("a typed command gets a spoken-style reply", { tag: "@cross" }, async ({ page, signedIn: _ }) => {
    await page.goto("/voice");
    await page.getByLabel("Command", { exact: true }).fill("what's pending");
    await page.getByRole("button", { name: "Send command" }).click();
    await expect(page.getByText(/nothing|no approvals|waiting/i).first()).toBeVisible();
  });

  test("create a voice key: shown once, then only its prefix", async ({ page, signedIn }) => {
    await page.goto("/voice");
    await page.getByRole("button", { name: "New key" }).click();
    await page.getByLabel("Name").fill("Kitchen speaker");
    await page.getByRole("button", { name: "Create key" }).click();
    await expect(page.getByRole("textbox", { name: "Voice key" })).toHaveValue(/^hv_/);
    const key = await page.getByRole("textbox", { name: "Voice key" }).inputValue();
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByText("Kitchen speaker")).toBeVisible();
    const keys = await signedIn.call<{ items: { name: string }[] }>("GET", "/voice/keys");
    expect(keys.body.items).toHaveLength(1);
    expect(JSON.stringify(keys.body)).not.toContain(key);
  });

  test("a wrong voice key is refused", async () => {
    const { API_URL } = await import("../env.js");
    const r = await fetch(`${API_URL}/voice/command`, {
      method: "POST",
      headers: { authorization: "Bearer hv_not_a_real_key", "content-type": "application/json" },
      body: JSON.stringify({ text: "status" }),
    });
    expect(r.status).toBe(401);
  });
});

test.describe("audit log", () => {
  test("settings changes show up in the audit log", async ({ page, signedIn: _ }) => {
    await page.goto("/workspace");
    await page.getByLabel("Name").fill("AUDIT_ME");
    await page.getByLabel("Value").fill("x".repeat(12));
    await page.getByRole("button", { name: "Add" }).click();
    await expect(page.getByText("AUDIT_ME").first()).toBeVisible();
    await page.goto("/audit");
    await expect(page.getByRole("main").getByText(/AUDIT_ME/).first()).toBeVisible();
  });

  test("a viewer in a team can't read its audit log", async ({ page, api: owner }) => {
    const { teamWithMember, setActiveWorkspace } = await import("./fixtures.js");
    const viewer = await register();
    const ws = await teamWithMember(owner, viewer, "viewer");
    await signIn(page, viewer);
    await setActiveWorkspace(page, ws);
    await page.goto("/audit");
    await expect(page.getByText("Approvers and owners only")).toBeVisible();
  });
});
