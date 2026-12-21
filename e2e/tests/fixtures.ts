// Shared helpers: every test gets its own freshly registered user (so tests never share data and can
// run in parallel), an API client with that user's token, and a page that is already signed in.
import { randomUUID } from "node:crypto";
import { test as base, expect, type Page } from "@playwright/test";
import { API_URL } from "../env.js";

export type Api = {
  token: string;
  email: string;
  call: <T = Record<string, unknown>>(method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: T }>;
};

const PASSWORD = "e2e-pass-123";

export async function register(email = `u-${randomUUID().slice(0, 12)}@e2e.test`): Promise<Api> {
  const res = await fetch(`${API_URL}/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`register ${email}: ${res.status} ${await res.text()}`);
  const { token } = (await res.json()) as { token: string };
  return {
    token,
    email,
    async call(method, path, body, headers = {}) {
      const r = await fetch(`${API_URL}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await r.text();
      return { status: r.status, body: (text ? JSON.parse(text) : {}) as never };
    },
  };
}

/** Puts the session in localStorage before any page script runs, as the login page would. */
export async function signIn(page: Page, api: Api, theme: "light" | "dark" = "light") {
  await page.addInitScript(
    ([session, t]) => {
      window.localStorage.setItem("harness.session", session);
      window.localStorage.setItem("theme", t);
    },
    [JSON.stringify({ token: api.token, email: api.email }), theme] as const,
  );
}

/** Makes a team workspace the active one for this page (the dashboard keeps its id in localStorage). */
export async function setActiveWorkspace(page: Page, workspaceId: string) {
  await page.addInitScript((id) => window.localStorage.setItem("harness.workspace", id), workspaceId);
}

/** Below the md breakpoint (768px) the sidebar is a sheet behind the menu button; open it there.
 *  Decided by viewport, not isVisible(): that is an instant check and loses the race with the first render. */
export async function openNav(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) < 768) await page.getByRole("button", { name: "Open menu" }).click();
}

/** A team workspace owned by `owner`, with `member` joined in `role` through a real invite. */
export async function teamWithMember(owner: Api, member: Api, role: "viewer" | "member" | "approver") {
  const ws = await owner.call<{ id: string }>("POST", "/workspaces", { name: `Team ${randomUUID().slice(0, 6)}` });
  const inv = await owner.call<{ url: string }>("POST", `/workspaces/${ws.body.id}/invites`, { email: member.email, role });
  const token = inv.body.url.split("/").pop()!;
  const acc = await member.call("POST", `/invites/${token}/accept`);
  if (acc.status >= 300) throw new Error(`accept invite: ${acc.status} ${JSON.stringify(acc.body)}`);
  return ws.body.id;
}

/** Starts a run through the API and returns its id. */
export async function startRun(api: Api, task: string, extra: Record<string, unknown> = {}): Promise<string> {
  const { workspaceId, ...rest } = extra as { workspaceId?: string };
  const r = await api.call<{ runId: string }>("POST", "/runs", { task, ...rest }, workspaceId ? { "x-workspace-id": workspaceId } : {});
  if (r.status !== 202 && r.status !== 201) throw new Error(`start run: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.runId;
}

/** Waits (web-first, via expect.poll) until the run reaches one of the statuses, and returns it. */
export async function waitForStatus(api: Api, runId: string, statuses: string[], timeout = 45_000): Promise<Record<string, unknown>> {
  let run: Record<string, unknown> = {};
  await expect
    .poll(
      async () => {
        run = (await api.call<Record<string, unknown>>("GET", `/runs/${runId}`)).body;
        return String(run.status);
      },
      { timeout, message: `run ${runId} reaching ${statuses.join("|")}` },
    )
    .toMatch(new RegExp(`^(${statuses.join("|")})$`));
  return run;
}

export const test = base.extend<{ api: Api; signedIn: Api }>({
  // eslint-disable-next-line no-empty-pattern
  api: async ({}, use) => use(await register()),
  signedIn: async ({ page, api }, use) => {
    await signIn(page, api);
    await use(api);
  },
});

export { expect, PASSWORD };
