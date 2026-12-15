# scripts

Developer scripts, as the `@harness/scripts` workspace package. Run from the repo root:

- `pnpm demo:loop`: Phase 1 demo. Runs the bare agent loop (Claude + local Docker sandbox) on
  "print the first 20 primes". Needs Docker running and `ANTHROPIC_API_KEY` in `.env` (or `ant auth login`).
