// Phase 1 demo: the bare agent loop against real Claude + a local Docker sandbox.
// Run from the repo root: pnpm demo:loop
import { randomUUID } from "node:crypto";
import { ClaudeProvider } from "@harness/llm";
import { dockerAvailable, LocalDockerSandbox } from "@harness/sandbox";
import { consoleLogger, DEFAULT_MODEL, runAgentLoop } from "@harness/worker";

const TASK = "Write a Python script that prints the first 20 prime numbers, run it, and tell me the output.";

async function main(): Promise<number> {
  if (!(await dockerAvailable())) {
    console.error("Docker is not reachable. Start Docker Desktop and retry.");
    return 1;
  }

  const runId = `demo-${randomUUID().slice(0, 8)}`;
  console.log(`run ${runId} · model ${DEFAULT_MODEL}\ntask: ${TASK}\n`);

  const sandbox = await LocalDockerSandbox.create();
  console.log(`sandbox container: ${sandbox.id}\n`);
  // `finally` doesn't run on Ctrl+C, so remove the container explicitly.
  process.once("SIGINT", () => {
    void sandbox.kill().finally(() => process.exit(130));
  });
  try {
    const result = await runAgentLoop({
      runId,
      task: TASK,
      llm: new ClaudeProvider(),
      sandbox,
      effort: "high",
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
