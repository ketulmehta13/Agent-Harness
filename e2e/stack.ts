// Starts everything the browser tests talk to, except the web app (Playwright starts that separately):
// the harness_e2e database (migrated, never wiped: every test signs up its own user), a local
// Temporal test server, the scripted mock model, the worker and the API.
// The worker runs agent tools in the normal LocalDockerSandbox (rule 3), so Docker must be up.
// No .env is read: the processes get only the settings below, so no real key can be used by accident.
// Process output goes to e2e/.data/stack.log, so the test report stays readable.
import { spawn, execSync, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { API_PORT, API_URL, E2E_DATABASE_URL, MOCK_LLM_PORT, WEB_URL, WORKER_HEALTH_PORT } from "./env.js";
import { startMockLlm } from "./mock-llm.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const data = fileURLToPath(new URL("./.data", import.meta.url));
const artifacts = `${data}/artifacts`;
mkdirSync(artifacts, { recursive: true });
const log = createWriteStream(`${data}/stack.log`, { flags: "w" });
const say = (line: string) => {
  console.log(line);
  log.write(`${line}\n`);
};

execSync("npx prisma migrate deploy", {
  cwd: `${root}packages/db`,
  env: { ...process.env, DATABASE_URL: E2E_DATABASE_URL },
  stdio: "pipe",
});
say("[e2e] database migrated");

const llm = await startMockLlm(MOCK_LLM_PORT);
const temporal = await TestWorkflowEnvironment.createLocal({ server: { log: { format: "pretty", level: "error" } } });
say(`[e2e] temporal on ${temporal.address}, mock model on :${MOCK_LLM_PORT}`);

const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot, // Windows needs it for sockets
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  DOCKER_HOST: process.env.DOCKER_HOST,
  DATABASE_URL: E2E_DATABASE_URL,
  REDIS_URL: process.env.REDIS_URL || "redis://localhost:6379",
  TEMPORAL_ADDRESS: temporal.address,
  JWT_SECRET: "e2e-only-jwt-secret-not-used-anywhere-else-0123456789",
  API_PORT: String(API_PORT),
  HEALTH_PORT: String(WORKER_HEALTH_PORT),
  WEB_ORIGIN: WEB_URL,
  LLM_PROVIDER: "groq",
  GROQ_API_KEY: "e2e-not-a-real-key",
  LLM_BASE_URL: `http://127.0.0.1:${MOCK_LLM_PORT}/v1`,
  LLM_MODEL: "e2e-mock",
  LLM_TIMEOUT_MS: "120000",
  REVIEWER: "off",
  SANDBOX: "local",
  CHECKPOINTS: "off",
  ARTIFACTS_DIR: artifacts,
  SECRETS_MASTER_KEY: Buffer.from("e2e-only-master-key-32-bytes!!!!").toString("base64"),
};

const children: ChildProcess[] = [];
function start(name: string, dir: string) {
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: `${root}apps/${dir}`, env, stdio: ["ignore", "pipe", "pipe"] });
  const tag = (chunk: Buffer) => log.write(chunk.toString().replace(/^(?=.)/gm, `[${name}] `));
  child.stdout!.on("data", tag);
  child.stderr!.on("data", tag);
  child.on("exit", (code) => {
    say(`[e2e] ${name} exited with ${code}`);
    if (!stopping) void stop(1);
  });
  children.push(child);
}

let stopping = false;
async function stop(code = 0) {
  stopping = true;
  for (const c of children) c.kill();
  llm.close();
  await temporal.teardown().catch(() => {});
  log.end();
  process.exit(code);
}
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());

async function waitFor(url: string, what: string) {
  for (let i = 0; i < 240; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  say(`[e2e] ${what} did not become ready (see e2e/.data/stack.log)`);
  await stop(1);
}

// Worker first: bundling the workflows takes a while and a lot of CPU. The API (whose /health/ready is
// what Playwright waits for) starts only once the worker polls, so no test starts a run nobody picks up.
start("worker", "worker");
await waitFor(`http://localhost:${WORKER_HEALTH_PORT}/health`, "worker");
start("api", "api");
await waitFor(`${API_URL}/health/ready`, "API");
say("[e2e] stack ready");
