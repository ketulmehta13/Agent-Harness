import { createHmac } from "node:crypto";
import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { configFromEnv } from "../src/config.js";
import { issueTask, verifyGithubSignature } from "../src/lib/github.js";
import { readiness } from "../src/lib/health.js";
import { tokenSigner } from "../src/lib/jwt.js";
import { hashPassword, verifyPassword } from "../src/lib/password.js";

describe("readiness", () => {
  it("ok only when every probe answers; a failing or hung probe is just 'down' (no error text leaks)", async () => {
    const r = await readiness(
      {
        db: async () => 1,
        redis: async () => {
          throw new Error("connect ECONNREFUSED redis://:secret@10.0.0.5:6379");
        },
        temporal: () => new Promise(() => {}), // never answers
      },
      50,
    );
    expect(r).toEqual({ ok: false, checks: { db: "ok", redis: "down", temporal: "down" } });
    expect(JSON.stringify(r)).not.toContain("secret");
    expect(await readiness({ db: async () => 1 })).toEqual({ ok: true, checks: { db: "ok" } });
  });
});

describe("password", () => {
  it("hashes with a random salt and verifies", async () => {
    const a = await hashPassword("pw-123456");
    const b = await hashPassword("pw-123456");
    expect(a).not.toBe(b);
    expect(await verifyPassword("pw-123456", a)).toBe(true);
    expect(await verifyPassword("pw-1234567", a)).toBe(false);
    expect(await verifyPassword("pw-123456", "garbage")).toBe(false);
  });
});

describe("jwt", () => {
  const signer = tokenSigner("x".repeat(32));
  it("round-trips the user id and rejects tampering or another secret", async () => {
    const token = await signer.sign("user-1");
    expect(await signer.verify(token)).toBe("user-1");
    expect(await tokenSigner("y".repeat(32)).verify(token)).toBeNull();
    expect(await signer.verify(`${token}x`)).toBeNull();
    // An unsigned token ("alg: none") must never pass.
    const [, payload] = token.split(".");
    expect(await signer.verify(`${Buffer.from('{"alg":"none"}').toString("base64url")}.${payload}.`)).toBeNull();
  });

  const key = new TextEncoder().encode("x".repeat(32));
  it("rejects an expired token", async () => {
    const past = Math.floor(Date.now() / 1000) - 60;
    const token = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject("user-1").setIssuedAt(past - 60).setExpirationTime(past).sign(key);
    expect(await signer.verify(token)).toBeNull();
  });

  it("rejects another algorithm, even with the right secret", async () => {
    const token = await new SignJWT({}).setProtectedHeader({ alg: "HS512" }).setSubject("user-1").setExpirationTime("1h").sign(key);
    expect(await signer.verify(token)).toBeNull();
  });

  it("rejects a valid token without a subject", async () => {
    const token = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(key);
    expect(await signer.verify(token)).toBeNull();
  });
});

describe("github", () => {
  it("verifies X-Hub-Signature-256 over the raw bytes", () => {
    const body = Buffer.from('{"a":1}');
    const good = `sha256=${createHmac("sha256", "s").update(body).digest("hex")}`;
    expect(verifyGithubSignature("s", body, good)).toBe(true);
    expect(verifyGithubSignature("s", Buffer.from('{"a": 1}'), good)).toBe(false); // same JSON, other bytes
    expect(verifyGithubSignature("other", body, good)).toBe(false);
    expect(verifyGithubSignature("s", body, undefined)).toBe(false);
    expect(verifyGithubSignature("s", body, "sha1=abc")).toBe(false);
  });

  it("builds a task only for issues.opened, truncating a huge body", () => {
    const payload = {
      action: "opened",
      issue: { number: 1, title: "T", body: "x".repeat(20_000), html_url: "u", user: null, labels: [] },
      repository: { full_name: "o/r" },
    };
    const task = issueTask("issues", payload)!;
    expect(task).toContain("[truncated]");
    expect(task.length).toBeLessThan(10_000);
    expect(issueTask("issues", { ...payload, action: "edited" })).toBeNull();
    expect(issueTask("push", payload)).toBeNull();
    expect(issueTask("issues", { action: "opened" })).toBeNull();
  });
});

describe("config", () => {
  it("reports integrations as booleans only", () => {
    const c = configFromEnv({ JWT_SECRET: "x".repeat(32), GROQ_API_KEY: "gsk_secret", E2B_API_KEY: " ", SANDBOX: "e2b" });
    expect(c.integrations).toEqual({ llmProvider: "groq", groq: true, anthropic: false, e2b: false, sandbox: "e2b", githubWebhook: false });
    expect(configFromEnv({ JWT_SECRET: "x".repeat(32) }).integrations?.llmProvider).toBe("claude");
  });

  it("requires a long JWT_SECRET and treats empty optionals as unset", () => {
    expect(() => configFromEnv({ JWT_SECRET: "short" })).toThrow(/32 characters/);
    const c = configFromEnv({ JWT_SECRET: "s".repeat(32), GITHUB_WEBHOOK_SECRET: "", API_PORT: "4100" });
    expect(c).toMatchObject({ jwtSecret: "s".repeat(32), port: 4100, webOrigin: "http://localhost:3000" });
    expect(c).not.toHaveProperty("githubWebhookSecret");
  });

  it("reads the previous webhook secret only alongside a current one", () => {
    const base = { JWT_SECRET: "s".repeat(32) };
    expect(configFromEnv({ ...base, GITHUB_WEBHOOK_SECRET: "new", GITHUB_WEBHOOK_SECRET_PREVIOUS: "old" })).toMatchObject({
      githubWebhookSecret: "new",
      githubWebhookSecretPrevious: "old",
    });
    expect(configFromEnv({ ...base, GITHUB_WEBHOOK_SECRET_PREVIOUS: "old" })).not.toHaveProperty("githubWebhookSecretPrevious");
  });
});
