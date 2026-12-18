// Feature 14 against Postgres: edits made on /memory are what the next run sees.
// Uses its own database (harness_worker_test, migrated by test/global-setup.ts).
import { afterAll, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { WORKER_TEST_DATABASE_URL } = await import("../../test/db-url.js");
  process.env.DATABASE_URL = WORKER_TEST_DATABASE_URL;
  delete (globalThis as { prisma?: unknown }).prisma;
});

const { prisma } = await import("@harness/db");
const { recallMemory } = await import("../activities/memory.js");
const { firstMessage } = await import("../core/agent-core.js");
const { listSkills, readSkill } = await import("./store.js");

const email = `mem-${Date.now().toString(36)}@example.com`;
const user = await prisma.user.create({ data: { email, passwordHash: "x" } });

afterAll(async () => {
  await prisma.memoryFact.deleteMany({ where: { userId: user.id } });
  await prisma.user.delete({ where: { id: user.id } }); // skills go with the user (cascade)
  await prisma.$disconnect();
});

describe("memory edits reach the next run", () => {
  it("a deleted fact is no longer in the next run's first message", async () => {
    const keep = await prisma.memoryFact.create({ data: { userId: user.id, text: "Prefers pnpm over npm" } });
    const gone = await prisma.memoryFact.create({ data: { userId: user.id, text: "Lives in Pune" } });
    const before = firstMessage("plan a trip", undefined, Date.now(), await recallMemory({ userId: user.id, task: "plan a trip" }));
    expect(before).toContain("Lives in Pune");

    // What DELETE /memory/facts/:id does.
    await prisma.memoryFact.delete({ where: { id: gone.id } });
    const after = firstMessage("plan a trip", undefined, Date.now(), await recallMemory({ userId: user.id, task: "plan a trip" }));
    expect(after).not.toContain("Lives in Pune");
    expect(after).toContain(keep.text);
  });

  it("the user's own skill is listed and loaded, and replaces a built-in of the same name for them only", async () => {
    await prisma.userSkill.create({ data: { userId: user.id, name: "release-notes", description: "Write release notes", body: "# release-notes\nStep 1" } });
    await prisma.userSkill.create({ data: { userId: user.id, name: "research", description: "My research way", body: "# research\nMine" } });

    const mine = await listSkills(user.id);
    expect(mine).toEqual(expect.arrayContaining([{ name: "release-notes", description: "Write release notes" }, { name: "research", description: "My research way" }]));
    expect(mine.filter((s) => s.name === "research")).toHaveLength(1);
    expect(await readSkill("research", user.id)).toContain("Mine");

    // Someone else still gets the built-in, and never sees this user's skills.
    expect(await readSkill("research", "someone-else")).toContain("Investigate a question");
    expect((await listSkills("someone-else")).map((s) => s.name)).not.toContain("release-notes");
    expect(await readSkill("../etc/passwd", user.id)).toBeUndefined();
  });
});
