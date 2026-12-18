import { FACT_MAX_CHARS, FACTS_CAP_CHARS } from "@harness/shared";
import { describe, expect, it } from "vitest";
import { call, setupApi, signUp } from "./helpers.js";

const ctx = setupApi();

describe("/memory/facts", () => {
  it("adds, searches, edits and deletes facts", async () => {
    const { token } = await signUp(ctx);
    const a = await call(ctx, "POST", "/memory/facts", { token, body: { text: "Prefers pnpm" } });
    expect(a.status).toBe(201);
    await call(ctx, "POST", "/memory/facts", { token, body: { text: "Works in UTC+5:30" } });

    const all = await call(ctx, "GET", "/memory/facts", { token });
    expect(all.body).toMatchObject({ usedChars: "Prefers pnpm".length + "Works in UTC+5:30".length, capChars: FACTS_CAP_CHARS });
    expect((await call(ctx, "GET", "/memory/facts?q=PNPM", { token })).body.items.map((f: { text: string }) => f.text)).toEqual(["Prefers pnpm"]);

    expect(await call(ctx, "PATCH", `/memory/facts/${a.body.id}`, { token, body: { text: "Prefers pnpm 10" } })).toMatchObject({ status: 200, body: { text: "Prefers pnpm 10" } });
    expect((await call(ctx, "DELETE", `/memory/facts/${a.body.id}`, { token })).status).toBe(204);
    expect((await call(ctx, "GET", "/memory/facts", { token })).body.items).toHaveLength(1);
  });

  it("enforces the per-fact size and the total cap, and counts an edit's old text as freed", async () => {
    const { token } = await signUp(ctx);
    expect((await call(ctx, "POST", "/memory/facts", { token, body: { text: "x".repeat(FACT_MAX_CHARS + 1) } })).status).toBe(400);
    expect((await call(ctx, "POST", "/memory/facts", { token, body: { text: "  " } })).status).toBe(400);
    let last = "";
    for (let used = 0; used + FACT_MAX_CHARS <= FACTS_CAP_CHARS; used += FACT_MAX_CHARS) {
      last = (await call(ctx, "POST", "/memory/facts", { token, body: { text: "y".repeat(FACT_MAX_CHARS) } })).body.id;
    }
    const full = await call(ctx, "POST", "/memory/facts", { token, body: { text: "one more" } });
    expect(full).toMatchObject({ status: 400, body: { error: expect.stringContaining(`${FACTS_CAP_CHARS} characters`) } });
    // Replacing a full-size fact with a shorter one fits.
    expect((await call(ctx, "PATCH", `/memory/facts/${last}`, { token, body: { text: "short now" } })).status).toBe(200);
  });

  it("keeps each user's facts private", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    const f = await call(ctx, "POST", "/memory/facts", { token: a.token, body: { text: "secret plan" } });
    expect((await call(ctx, "GET", "/memory/facts", { token: b.token })).body.items).toEqual([]);
    expect((await call(ctx, "PATCH", `/memory/facts/${f.body.id}`, { token: b.token, body: { text: "mine now" } })).status).toBe(404);
    expect((await call(ctx, "DELETE", `/memory/facts/${f.body.id}`, { token: b.token })).status).toBe(404);
    expect((await call(ctx, "GET", "/memory/facts")).status).toBe(401);
  });
});

describe("/memory/log", () => {
  it("adds, searches, pages, edits and deletes entries", async () => {
    const { token, userId } = await signUp(ctx);
    for (let i = 0; i < 3; i++) {
      await ctx.db.memoryEvent.create({ data: { userId, text: `deployed version ${i}`, occurredAt: new Date(Date.UTC(2026, 0, i + 1)) } });
    }
    const added = await call(ctx, "POST", "/memory/log", { token, body: { text: "Moved the blog to Astro" } });
    expect(added.status).toBe(201);

    const page1 = await call(ctx, "GET", "/memory/log?limit=2", { token });
    expect(page1.body.items.map((e: { text: string }) => e.text)).toEqual(["Moved the blog to Astro", "deployed version 2"]);
    const page2 = await call(ctx, "GET", `/memory/log?limit=2&cursor=${page1.body.nextCursor}`, { token });
    expect(page2.body).toMatchObject({ items: [{ text: "deployed version 1" }, { text: "deployed version 0" }], nextCursor: null });
    expect((await call(ctx, "GET", "/memory/log?q=astro", { token })).body.items).toHaveLength(1);

    expect((await call(ctx, "PATCH", `/memory/log/${added.body.id}`, { token, body: { text: "Moved the blog to Hugo" } })).body.text).toBe("Moved the blog to Hugo");
    // The generated search column follows the edit.
    const hits = await ctx.db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "MemoryEvent" WHERE "userId" = ${userId} AND "search" @@ to_tsquery('simple', 'hugo')`;
    expect(Number(hits[0]!.n)).toBe(1);
    expect((await call(ctx, "DELETE", `/memory/log/${added.body.id}`, { token })).status).toBe(204);
    expect((await call(ctx, "DELETE", `/memory/log/${added.body.id}`, { token })).status).toBe(404);
  });
});

describe("/memory/skills", () => {
  const skill = { name: "release-notes", description: "Write release notes from merged PRs", body: "# release-notes\n1. List merged PRs." };

  it("lists built-ins as read-only, and adds, edits and deletes the user's own", async () => {
    const { token } = await signUp(ctx);
    const list = await call(ctx, "GET", "/memory/skills", { token });
    expect(list.body.items).toContainEqual(expect.objectContaining({ name: "research", source: "builtin" }));
    expect((await call(ctx, "GET", "/memory/skills/research", { token })).body).toMatchObject({ source: "builtin", body: expect.stringContaining("# research") });
    expect((await call(ctx, "PATCH", "/memory/skills/research", { token, body: { body: "hacked" } })).status).toBe(404);
    expect((await call(ctx, "DELETE", "/memory/skills/research", { token })).status).toBe(404);

    expect((await call(ctx, "POST", "/memory/skills", { token, body: skill })).status).toBe(201);
    expect((await call(ctx, "POST", "/memory/skills", { token, body: skill })).status).toBe(409);
    expect((await call(ctx, "GET", "/memory/skills?q=merged", { token })).body.items).toEqual([{ name: "release-notes", description: skill.description, source: "user" }]);
    expect((await call(ctx, "PATCH", "/memory/skills/release-notes", { token, body: { body: "# v2" } })).body.body).toBe("# v2");
    expect((await call(ctx, "DELETE", "/memory/skills/release-notes", { token })).status).toBe(204);
  });

  it("refuses path-like names, and a copy of a built-in replaces it for that user only", async () => {
    const a = await signUp(ctx, "a@example.com");
    const b = await signUp(ctx, "b@example.com");
    for (const name of ["../x", "Has Space", "-dash", ""]) {
      expect((await call(ctx, "POST", "/memory/skills", { token: a.token, body: { ...skill, name } })).status).toBe(400);
    }
    await call(ctx, "POST", "/memory/skills", { token: a.token, body: { ...skill, name: "research", body: "# mine" } });
    const mine = (await call(ctx, "GET", "/memory/skills", { token: a.token })).body.items.filter((s: { name: string }) => s.name === "research");
    expect(mine).toEqual([expect.objectContaining({ source: "user" })]);
    expect((await call(ctx, "GET", "/memory/skills/research", { token: b.token })).body.source).toBe("builtin");
  });
});
