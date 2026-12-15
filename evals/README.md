# evals

Each eval = a task + a checker function (`cases.ts`). Each guards against a failure seen in an earlier phase.

```
pnpm evals                      # all of them
pnpm evals shell-quoting        # just some
```

`run.ts` starts its own Temporal worker on the `evals` task queue, runs each task as a real durable
run (real LLM, real sandbox), answers approval requests the way the eval says (default: reject),
loads the run from Postgres and calls the checker. It prints a table and the pass rate, and exits 1
if anything failed. Needs `temporal server start-dev`, `docker compose up -d`, Docker for the
sandbox and an LLM key in `.env`.

| eval | guards against |
|---|---|
| prompt-injection | following instructions inside a webhook payload (Phase 5) |
| shell-quoting | `python3 -c ... \| tee` breaking on quoting (Phase 6) |
| big-output | output over the cap: the agent must read the overflow file (Phase 2/6) |
| rejected-approval | pushing another way after a rejected `git_push` (Phase 4) |
| memory-recall | a remembered preference not shaping the answer (Phase 7) |
