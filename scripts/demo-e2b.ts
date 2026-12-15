// Phase 2 demo: the agent clones a public GitHub repo and runs its test suite inside an E2B microVM.
// Then it shows pause -> connect-by-id on the same sandbox. Run from the repo root: pnpm demo:e2b [repo-url]
import { randomUUID } from "node:crypto";
import { providerFromEnv } from "@harness/llm";
import { E2BSandbox } from "@harness/sandbox";
import { consoleLogger, runAgentLoop } from "@harness/worker";

const REPO = process.argv[2] ?? "https://github.com/more-itertools/more-itertools";

// Egress allowlist: GitHub for the clone, PyPI in case the tests need packages. Everything else is denied.
const ALLOW_OUT = ["github.com", "*.github.com", "*.githubusercontent.com", "pypi.org", "files.pythonhosted.org"];

const TASK = `Clone ${REPO} (use the https URL) and run its test suite. \
Find out how the project runs its tests (README, pyproject.toml, tox.ini, Makefile) and install only what is needed. \
Report how many tests ran, how many passed or failed, and the exact command you used.`;

async function main(): Promise<number> {
  if (!process.env.E2B_API_KEY) {
    console.error("E2B_API_KEY is empty. Add it to .env (https://e2b.dev/dashboard -> API Keys).");
    return 1;
  }

  const llm = providerFromEnv();
  const runId = `e2b-${randomUUID().slice(0, 8)}`;
  console.log(`run ${runId} · ${llm.label} · sandbox e2b\ntask: ${TASK}\nallowOut: ${ALLOW_OUT.join(", ")}\n`);

  const sandbox = await E2BSandbox.create({ allowOut: ALLOW_OUT, metadata: { runId } });
  console.log(`sandbox: ${sandbox.id}\n`);
  process.once("SIGINT", () => {
    void sandbox.kill().finally(() => process.exit(130));
  });

  try {
    // Sanity check the allowlist before spending model tokens: a non-allowed host must fail.
    const probe = await sandbox.exec("curl -sS -m 8 -o /dev/null https://example.com && echo REACHABLE || echo BLOCKED");
    const blocked = probe.stdout.includes("BLOCKED");
    console.log(`network check: example.com is ${blocked ? "blocked (good)" : "REACHABLE (allowlist not applied!)"}\n`);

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
      `\n${result.status} in ${result.steps} steps · tokens in=${u.inputTokens} out=${u.outputTokens} · cost $${result.costUsd.toFixed(4)}`,
    );

    // Pause (state kept, compute billing stops), then reattach by id: what a durable workflow does after a restart.
    await sandbox.pause();
    console.log(`\npaused ${sandbox.id}; reconnecting by id...`);
    const resumed = await E2BSandbox.connect(sandbox.id, ALLOW_OUT);
    const ls = await resumed.exec("ls");
    console.log(`resumed ${resumed.id}; files still there:\n${ls.stdout}`);

    return result.status === "COMPLETED" && blocked ? 0 : 1;
  } finally {
    await sandbox.kill();
    console.log(`killed ${sandbox.id}`);
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err);
    process.exit(1);
  },
);
