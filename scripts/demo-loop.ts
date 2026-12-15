// Phase 1 demo: the bare agent loop against a real LLM (Groq or Claude, from .env) + a local Docker sandbox.
// Run from the repo root: pnpm demo:loop
import { randomUUID } from "node:crypto";
import { providerFromEnv } from "@harness/llm";
import { dockerAvailable, sandboxFromEnv } from "@harness/sandbox";
import { consoleLogger, runAgentLoop } from "@harness/worker";

const TASK = "Write a Python script that prints the first 20 prime numbers, run it, and tell me the output.";

async function main(): Promise<number> {
  if ((process.env.SANDBOX || "local") === "local" && !(await dockerAvailable())) {
    console.error("Docker is not reachable. Start Docker Desktop and retry.");
    return 1;
  }

  // Provider comes from .env: LLM_PROVIDER=groq (free) or claude. See .env.example.
  const llm = providerFromEnv();
  const runId = `demo-${randomUUID().slice(0, 8)}`;
  console.log(`run ${runId} · ${llm.label}\ntask: ${TASK}\n`);

  // SANDBOX=local (Docker, default) or e2b. The primes task needs no network, so no allowlist.
  const sandbox = await sandboxFromEnv();
  console.log(`sandbox: ${sandbox.id}\n`);
  // `finally` doesn't run on Ctrl+C, so remove the container explicitly.
  process.once("SIGINT", () => {
    void sandbox.kill().finally(() => process.exit(130));
  });
  try {
    const result = await runAgentLoop({
      runId,
      task: TASK,
      llm: llm.provider,
      model: llm.model,
      maxToolOutputChars: llm.maxToolOutputChars,
      ...(llm.effort ? { effort: llm.effort } : {}),
      sandbox,
      onEvent: consoleLogger(),
    });

    const u = result.usage;
    console.log(
      `\n${result.status} in ${result.steps} steps · tokens in=${u.inputTokens} out=${u.outputTokens} ` +
        `cacheRead=${u.cacheReadTokens} cacheWrite=${u.cacheWriteTokens} · cost $${result.costUsd.toFixed(4)}`,
    );
    return result.status === "COMPLETED" ? 0 : 1;
  } finally {
    // Always remove the container, even when the run fails or throws.
    await sandbox.kill();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err);
    process.exit(1);
  },
);
