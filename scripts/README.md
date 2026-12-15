# scripts

Developer scripts, as the `@harness/scripts` workspace package. Run from the repo root:

- `pnpm demo:loop`: Phase 1 demo. Runs the bare agent loop (Claude + local Docker sandbox) on
  "print the first 20 primes". Needs Docker running and `GROQ_API_KEY` in `.env` (free, console.groq.com/keys),
  or `LLM_PROVIDER=claude` + `ANTHROPIC_API_KEY`. `SANDBOX=e2b` runs it in E2B instead of Docker.
- `pnpm demo:e2b [repo-url]`: Phase 2 demo. Clones a public GitHub repo (default more-itertools) and runs
  its tests inside an E2B microVM with an egress allowlist (GitHub + PyPI only), then pauses and
  reconnects to the sandbox by id. Needs `E2B_API_KEY` in `.env`.
- `pnpm start-run [--task "..."] [--key <key>]`: Phase 3. Starts a durable `agentWorkflow` run on the
  Temporal worker (`pnpm worker` must be running) and prints its events live from Redis. The default task
  is six slow, one-tool-per-step commands, made for the kill-the-worker crash test. Reusing a `--key`
  attaches to that run instead of starting a second one.
