import { describe, expect, it } from "vitest";
import { call, setupApi, signUp, WEB_ORIGIN } from "./helpers.js";

const ctx = setupApi({
  integrations: { llmProvider: "groq", groq: true, anthropic: false, e2b: false, sandbox: "local", githubWebhook: true },
});

describe("basics", () => {
  it("GET /health is public", async () => {
    expect(await call(ctx, "GET", "/health")).toMatchObject({ status: 200, body: { ok: true } });
  });

  it("GET /health/ready is public and checks Postgres", async () => {
    expect(await call(ctx, "GET", "/health/ready")).toMatchObject({ status: 200, body: { ok: true, checks: { db: "ok" } } });
  });

  it("CORS: allows the dashboard origin only, and answers preflight", async () => {
    const pre = await call(ctx, "OPTIONS", "/runs", { headers: { Origin: WEB_ORIGIN, "Access-Control-Request-Method": "POST" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe(WEB_ORIGIN);
    expect(pre.headers.get("access-control-allow-headers")).toContain("Authorization");

    const other = await call(ctx, "GET", "/health", { headers: { Origin: "https://evil.example" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("unknown routes are a JSON 404", async () => {
    expect(await call(ctx, "GET", "/nope")).toMatchObject({ status: 404, body: { error: "route not found" } });
  });
});

describe("auth", () => {
  it("register returns a token that works; the password is stored hashed", async () => {
    const r = await call(ctx, "POST", "/auth/register", { body: { email: " A@Example.com ", password: "correct horse" } });
    expect(r.status).toBe(201);
    expect(r.body.user.email).toBe("a@example.com");
    const stored = await ctx.db.user.findUniqueOrThrow({ where: { email: "a@example.com" } });
    expect(stored.passwordHash).toMatch(/^scrypt\$/);
    expect(stored.passwordHash).not.toContain("correct horse");
    expect((await call(ctx, "GET", "/agents", { token: r.body.token })).status).toBe(200);
  });

  it("register rejects a duplicate email (409) and bad input (400)", async () => {
    await signUp(ctx);
    expect((await call(ctx, "POST", "/auth/register", { body: { email: "a@example.com", password: "another one" } })).status).toBe(409);
    const bad = await call(ctx, "POST", "/auth/register", { body: { email: "not-an-email", password: "short" } });
    expect(bad.status).toBe(400);
    expect(bad.body.issues.map((i: { path: string }) => i.path).sort()).toEqual(["email", "password"]);
  });

  it("login: right password -> token; wrong password or unknown email -> the same 401", async () => {
    await signUp(ctx);
    const ok = await call(ctx, "POST", "/auth/login", { body: { email: "a@example.com", password: "correct horse" } });
    expect(ok.status).toBe(200);
    expect(typeof ok.body.token).toBe("string");
    const wrong = await call(ctx, "POST", "/auth/login", { body: { email: "a@example.com", password: "wrong horse" } });
    const unknown = await call(ctx, "POST", "/auth/login", { body: { email: "b@example.com", password: "correct horse" } });
    expect(wrong).toMatchObject({ status: 401, body: { error: "invalid email or password" } });
    expect(unknown.body).toEqual(wrong.body);
  });

  it("protected routes need a valid bearer token", async () => {
    expect((await call(ctx, "GET", "/agents")).status).toBe(401);
    expect((await call(ctx, "GET", "/agents", { token: "forged.token.value" })).status).toBe(401);
    // A query-string token is accepted only on the SSE stream route.
    const { token } = await signUp(ctx);
    expect((await call(ctx, "GET", `/agents?access_token=${token}`)).status).toBe(401);
  });
});

describe("GET /me", () => {
  it("returns the user and integration flags, never key values", async () => {
    const { token } = await signUp(ctx);
    const r = await call(ctx, "GET", "/me", { token });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ email: "a@example.com" });
    expect(r.body.integrations).toEqual({ llmProvider: "groq", groq: true, anthropic: false, e2b: false, sandbox: "local", githubWebhook: true });
    expect(JSON.stringify(r.body)).not.toContain("gsk_test_key");
    expect((await call(ctx, "GET", "/me")).status).toBe(401);
  });
});

describe("agents", () => {
  const agent = { name: "triage", systemPrompt: "Be brief.", tools: ["bash", "read_file"], maxSteps: 10, allowOut: ["pypi.org"] };

  it("create with defaults, list, get, patch only sent fields", async () => {
    const { token } = await signUp(ctx);
    const created = await call(ctx, "POST", "/agents", { token, body: { name: "minimal" } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: "minimal", systemPrompt: "", model: null, tools: [], maxSteps: 30, allowOut: [] });

    const full = await call(ctx, "POST", "/agents", { token, body: agent });
    const list = await call(ctx, "GET", "/agents", { token });
    expect(list.body.items).toHaveLength(2);
    expect((await call(ctx, "GET", `/agents/${full.body.id}`, { token })).body).toMatchObject(agent);

    const patched = await call(ctx, "PATCH", `/agents/${full.body.id}`, { token, body: { maxSteps: 5, model: "llama-3.3-70b-versatile" } });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ ...agent, maxSteps: 5, model: "llama-3.3-70b-versatile" });
  });

  it("stores the agent's git author (null by default), validates the email, and offers git_commit", async () => {
    const { token } = await signUp(ctx);
    const created = await call(ctx, "POST", "/agents", { token, body: { name: "committer", tools: ["git_commit"], gitName: "Release bot", gitEmail: "bot@example.com" } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ tools: ["git_commit"], gitName: "Release bot", gitEmail: "bot@example.com" });
    const id = (created.body as { id: string }).id;
    expect((await call(ctx, "PATCH", `/agents/${id}`, { token, body: { gitEmail: "not-an-email" } })).status).toBe(400);
    expect((await call(ctx, "PATCH", `/agents/${id}`, { token, body: { gitName: null } })).body).toMatchObject({ gitName: null, gitEmail: "bot@example.com" });
    expect((await call(ctx, "POST", "/agents", { token, body: { name: "plain" } })).body).toMatchObject({ gitName: null, gitEmail: null });
  });

  it("validates tool names, limits and hosts", async () => {
    const { token } = await signUp(ctx);
    const r = await call(ctx, "POST", "/agents", { token, body: { name: "x", tools: ["rm_rf"], maxSteps: 1000, allowOut: ["a b"] } });
    expect(r.status).toBe(400);
    expect(r.body.issues.map((i: { path: string }) => i.path).sort()).toEqual(["allowOut.0", "maxSteps", "tools.0"]);
  });

  it("users can't see or change each other's agents", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    const created = await call(ctx, "POST", "/agents", { token: a.token, body: agent });
    expect((await call(ctx, "GET", `/agents/${created.body.id}`, { token: b.token })).status).toBe(404);
    expect((await call(ctx, "PATCH", `/agents/${created.body.id}`, { token: b.token, body: { name: "mine" } })).status).toBe(404);
    expect((await call(ctx, "GET", "/agents", { token: b.token })).body.items).toEqual([]);
  });
});
