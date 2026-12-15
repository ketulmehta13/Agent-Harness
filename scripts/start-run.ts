// Phase 3: start one durable run on the Temporal worker and stream its events from Redis.
// Run from the repo root (worker must be running: pnpm worker):
//   pnpm start-run                      default multi-step task (good for the crash test)
//   pnpm start-run --task "..."         your own task
//   pnpm start-run --task git           Phase 4 demo: commit, then git_push (pauses for: pnpm approve-run <runId> yes|no)
//   pnpm start-run --task long          Phase 6 demo: a long task that compacts its context (continueAsNew)
//   pnpm start-run --key <key>         idempotency key; reusing one attaches to that run instead of starting a new one
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { parseRunRequest, runChannel, runWorkflowId, TASK_QUEUE, type RunEvent } from "@harness/shared";
import { consoleLogger, type agentWorkflow } from "@harness/worker";
import { Client, Connection, WorkflowExecutionAlreadyStartedError, WorkflowIdReusePolicy } from "@temporalio/client";
import { Redis } from "ioredis";

// One tool call per reply + a sleep per step gives you time to kill the worker mid-run. Each step
// appends a line to progress.log, so a re-executed step would show up as a duplicate line.
const DEFAULT_TASK = `Do the following 6 steps in order. Make exactly ONE bash tool call per reply and wait for its result before the next step.
1. Run: echo "step 1 $(date +%T)" >> /tmp/progress.log && sleep 8
2. Run: echo "step 2 $(date +%T)" >> /tmp/progress.log && sleep 8
3. Run: echo "step 3 $(date +%T)" >> /tmp/progress.log && sleep 8
4. Run: echo "step 4 $(date +%T)" >> /tmp/progress.log && sleep 8
5. Run: echo "step 5 $(date +%T)" >> /tmp/progress.log && sleep 8
6. Run: cat /tmp/progress.log
Then reply with the exact contents of /tmp/progress.log as your final answer.`;

// The push goes to a bare repo inside the sandbox (no network), so approving it is harmless in dev.
const GIT_TASK = `In the sandbox:
1. Create a bare repository: git init --bare /workspace/origin.git
2. Create a repository at /workspace/app with a README.md containing one line about this demo, and commit it.
3. Add /workspace/origin.git as the remote "origin" of /workspace/app.
4. Push branch main of /workspace/app to origin using the git_push tool.
5. If the push ran, show the pushed commit with: git -C /workspace/origin.git log --oneline
Reply with what was pushed, or why it was not.`;

// Bulky tool outputs push the prompt past the compaction threshold (5,000 tokens on Groq) several
// times. The number from step 1 must survive compaction into the final answer.
const LONG_TASK = `Do these steps in order. Make exactly ONE tool call per reply and wait for its result.
1. Run: python3 -c "import random; print(random.randint(100000, 999999))" | tee /workspace/code.txt   (remember this number)
2. Write /workspace/stats.py: functions mean, median, mode, variance and stdev (only the math module), each with a docstring.
3. Write /workspace/test_stats.py: plain assert tests for every function, and a main block that runs them and prints ALL OK.
4. Run: python3 /workspace/test_stats.py   (if it fails, fix the code and run it again)
5. Run: python3 -c "import this"
6. Run: seq 1 400 | python3 -c "import sys, statistics as s; d=[int(x) for x in sys.stdin]; print(s.mean(d), s.median(d), s.pstdev(d))"
7. Run: python3 -c "help(len); help(sorted)"
8. Run: ls -la /workspace && wc -l /workspace/*.py
9. Run: cat /workspace/stats.py
Final answer: the number from step 1, whether the tests passed, and the line counts from step 8.`;

// Phase 7 demo. memory1 states a preference; memory2 is a separate run that never mentions it, so a
// signed, bulleted answer proves it came from memory. helper delegates research to a child agent.
const MEMORY1_TASK = `Please remember this for all future runs: I prefer answers as short bullet points, and always sign them "— K".
Now: run python3 --version in the sandbox and tell me the version.`;
const MEMORY2_TASK = "Run: python3 -c \"import sys; print(sys.platform)\" and tell me the platform.";
const HELPER_TASK = `Use spawn_helper to delegate this research to a helper: "Find out which Python standard-library modules for compression are available in the sandbox (try importing zlib, gzip, bz2, lzma, zipfile, tarfile) and report which import successfully."
Then give me the helper's findings in your final answer.`;

const PRESETS: Record<string, string> = {
  git: GIT_TASK,
  long: LONG_TASK,
  memory1: MEMORY1_TASK,
  memory2: MEMORY2_TASK,
  helper: HELPER_TASK,
};

const { values: args } = parseArgs({
  options: { task: { type: "string" }, key: { type: "string" } },
});

async function main(): Promise<number> {
  const req = parseRunRequest({
    source: "api",
    userId: "local-dev",
    task: args.task ? (PRESETS[args.task] ?? args.task) : DEFAULT_TASK,
    idempotencyKey: args.key ?? randomUUID().slice(0, 8),
  });
  const workflowId = runWorkflowId(req.idempotencyKey);

  // Subscribe before starting so no event is missed. Redis pub/sub is live-only (no history);
  // the durable record is the Run/Step rows in Postgres and the workflow history in Temporal.
  const sub = new Redis(process.env.REDIS_URL || "redis://localhost:6379");
  const log = consoleLogger();
  await sub.subscribe(runChannel(workflowId));
  sub.on("message", (_channel, raw) => {
    const event = JSON.parse(raw) as RunEvent;
    log(event);
    if (event.type === "approval_needed") {
      console.log(`    waiting for you: pnpm approve-run ${workflowId} yes   (or no)`);
    }
  });

  const connection = await Connection.connect({ address: process.env.TEMPORAL_ADDRESS || "localhost:7233" });
  const client = new Client({ connection });
  try {
    let handle;
    try {
      handle = await client.workflow.start<typeof agentWorkflow>("agentWorkflow", {
        taskQueue: TASK_QUEUE,
        workflowId, // same key -> same id -> Temporal rejects a duplicate start (trigger idempotency)
        args: [req],
        // Also after the run has finished: reusing a key attaches to that run, never restarts it.
        workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
      });
      console.log(`started ${workflowId}`);
    } catch (err) {
      if (!(err instanceof WorkflowExecutionAlreadyStartedError)) throw err;
      handle = client.workflow.getHandle<typeof agentWorkflow>(workflowId);
      console.log(`${workflowId} already exists; attaching to it`);
    }
    console.log(`UI: http://localhost:8233/namespaces/default/workflows/${workflowId}\n`);

    const result = await handle.result();
    const u = result.usage;
    console.log(
      `\n${result.status} in ${result.steps} steps · in=${u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens} out=${u.outputTokens} · $${result.costUsd.toFixed(4)}`,
    );
    if (result.finalText) console.log(`\nfinal answer:\n${result.finalText}`);
    if (result.error) console.log(`\nerror: ${result.error}`);
    return result.status === "COMPLETED" ? 0 : 1;
  } finally {
    sub.disconnect();
    await connection.close();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
