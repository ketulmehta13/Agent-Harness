// Workspace secrets (feature 17) through the real runTool activity and Postgres: a secret reaches the sandbox
// only as an env var of the one command that named it, and its value appears in nothing else: not the tool
// result the model reads, not RunEvents, not the Step row, not console output. The sandbox is a fake.
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSandbox, ExecOptions, ExecResult } from "@harness/sandbox";
import type * as Context from "./context.js";

await vi.hoisted(async () => {
  const { WORKER_TEST_DATABASE_URL } = await import("../../test/db-url.js");
  process.env.DATABASE_URL = WORKER_TEST_DATABASE_URL;
  process.env.LLM_PROVIDER = "groq";
  process.env.GROQ_API_KEY ||= "test-key-unused";
  delete (globalThis as { prisma?: unknown }).prisma;
});
process.env.SECRETS_MASTER_KEY = randomBytes(32).toString("base64");

const VALUE = `tok_${randomBytes(12).toString("hex")}`;

// Echoes env values back the way a careless command would (echo "$API_TOKEN"), and streams it as stdout.
const execs: { cmd: string; opts: ExecOptions | undefined }[] = [];
const fake: AgentSandbox = {
  id: "fake",
  exec: async (cmd, opts): Promise<ExecResult> => {
    execs.push({ cmd, opts });
    const stdout = `token=${opts?.env?.API_TOKEN ?? "(unset)"} again ${opts?.env?.API_TOKEN ?? ""}\n`;
    opts?.onStdout?.(stdout);
    return { stdout, stderr: `warn: ${opts?.env?.API_TOKEN ?? ""}`, exitCode: 0 };
  },
  readFile: async () => "",
  writeFile: async () => {},
  checkpoint: async () => "",
  pause: async () => {},
  kill: async () => {},
};
const published: string[] = [];
vi.mock("./context.js", async (orig) => ({
  ...(await orig<typeof Context>()),
  sandboxFor: async () => fake,
  withHeartbeat: <T>(fn: () => Promise<T>) => fn(),
  redisClient: () => ({ publish: async (_ch: string, msg: string) => void published.push(msg) }),
}));

const { ensurePersonalWorkspace, prisma, saveSecret } = await import("@harness/db");
const { runTool } = await import("./tools.js");
const { startRun } = await import("./run.js");
const { executeToolCall } = await import("../tools/execute.js");
const { toolsWith } = await import("../tools/registry.js");

const tag = `secrets-${Date.now().toString(36)}`;
let userId: string;
let otherId: string;
let ws: string;
let otherWs: string;
let runId: string;
let index = 0;
const logged: string[] = [];

const call = (name: string, input: unknown) =>
  runTool({ runId, userId, workflowId: "wf", sandboxId: "fake", step: 1, index: index++, call: { id: `c${index}`, name, input } });

beforeAll(async () => {
  userId = (await prisma.user.create({ data: { email: `${tag}@example.com`, passwordHash: "x" } })).id;
  otherId = (await prisma.user.create({ data: { email: `${tag}-2@example.com`, passwordHash: "x" } })).id;
  ws = await ensurePersonalWorkspace(prisma, userId);
  otherWs = await ensurePersonalWorkspace(prisma, otherId);
  await saveSecret(prisma, ws, "API_TOKEN", VALUE, userId);
  await saveSecret(prisma, otherWs, "OTHER_TOKEN", "their-token-value", otherId);
  runId = `${tag}-run`;
  await startRun({ runId, workflowId: "wf", req: { source: "api", userId, task: "t", idempotencyKey: runId } });
});
beforeEach(() => {
  execs.length = 0;
  published.length = 0;
  logged.length = 0;
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
  }
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await prisma.run.deleteMany({ where: { userId: { in: [userId, otherId] } } });
  await prisma.workspace.deleteMany({ where: { id: { in: [ws, otherWs] } } }); // secrets + memberships cascade
  await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
  await prisma.$disconnect();
});

describe("workspace secrets in tool calls", () => {
  it("injects the value as an env var for that command only and masks it everywhere it could leak", async () => {
    const out = await call("bash_with_secrets", { command: 'echo "token=$API_TOKEN"', secrets: ["API_TOKEN"] });
    expect(out.isError).toBe(false);
    // The sandbox got it (as env, not in the command text)...
    expect(execs).toHaveLength(1);
    expect(execs[0]!.opts?.env).toEqual({ API_TOKEN: VALUE });
    expect(execs[0]!.cmd).not.toContain(VALUE);
    // ...the model reads it masked (stdout and stderr), and nothing streamed live.
    expect(out.output).toContain("token=[secret API_TOKEN] again [secret API_TOKEN]");
    expect(out.output).toContain("warn: [secret API_TOKEN]");
    expect(out.output).not.toContain(VALUE);
    expect(execs[0]!.opts?.onStdout).toBeUndefined();
    expect(published.some((e) => e.includes('"stdout"'))).toBe(false);
    // Step row (what replays, checkpoints and the API's run detail read), events and logs: no value.
    const rows = await prisma.step.findMany({ where: { runId } });
    expect(JSON.stringify(rows)).not.toContain(VALUE);
    expect(published.join("\n")).not.toContain(VALUE);
    expect(logged.join("\n")).not.toContain(VALUE);
    // Secret access is audited (feature 18): which names, for which run and tool; never the value.
    const used = await prisma.auditEvent.findMany({ where: { action: "secret.use", runId } });
    expect(used).toHaveLength(1);
    expect(used[0]).toMatchObject({ workspaceId: ws, actorType: "system", meta: { names: ["API_TOKEN"], tool: "bash_with_secrets", owner: userId } });
    expect(JSON.stringify(used)).not.toContain(VALUE);
  });

  it("gives the next ordinary bash call no secrets and keeps its live output", async () => {
    const out = await call("bash", { command: "echo hi" });
    expect(execs[0]!.opts?.env).toBeUndefined();
    expect(execs[0]!.opts?.onStdout).toBeTypeOf("function");
    expect(out.output).toContain("token=(unset)");
  });

  it("refuses a secret this workspace doesn't have, without running anything (another workspace's included)", async () => {
    const out = await call("bash_with_secrets", { command: "echo $OTHER_TOKEN", secrets: ["API_TOKEN", "OTHER_TOKEN"] });
    expect(out.isError).toBe(true);
    expect(out.output).toMatch(/not set in this workspace: OTHER_TOKEN/);
    const refused = await prisma.auditEvent.findFirst({ where: { action: "secret.use", runId, dedupeKey: `secret.use:${runId}:${index - 1}` } });
    expect(refused?.meta).toMatchObject({ refused: true, missing: ["OTHER_TOKEN"] });
    expect(out.output).not.toContain("their-token-value");
    expect(out.output).not.toContain(VALUE);
    expect(execs).toHaveLength(0);
  });

  it("rejects a malformed secret name before touching the vault", async () => {
    const out = await call("bash_with_secrets", { command: "env", secrets: ["api_token"] });
    expect(out.isError).toBe(true);
    expect(out.output).toMatch(/UPPER_SNAKE_CASE/);
    expect(execs).toHaveLength(0);
  });

  it("list_secrets shows names only", async () => {
    const out = await call("list_secrets", {});
    expect(out.output).toBe("Secrets in this workspace: API_TOKEN");
    expect(out.output).not.toContain(VALUE);
  });

  it("errors (doesn't run) when the run has no workspace secrets at all", async () => {
    const out = await executeToolCall(
      { id: "x", name: "bash_with_secrets", input: { command: "echo $API_TOKEN", secrets: ["API_TOKEN"] } },
      toolsWith([]),
      fake,
      { runId: "r", userId: "u", step: 1, index: 0 },
    );
    expect(out).toMatchObject({ isError: true });
    expect(out.output).toMatch(/no workspace secrets/);
    expect(execs).toHaveLength(0);
  });

  it("a retried activity returns the saved (masked) result instead of decrypting and running again", async () => {
    const before = index;
    await call("bash_with_secrets", { command: "echo $API_TOKEN", secrets: ["API_TOKEN"] });
    index = before; // same (runId, index): what Temporal's retry would send
    const again = await call("bash_with_secrets", { command: "echo $API_TOKEN", secrets: ["API_TOKEN"] });
    expect(execs).toHaveLength(1);
    expect(again.output).not.toContain(VALUE);
  });
});
