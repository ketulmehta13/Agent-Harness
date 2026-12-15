# Phase 0 — Setup

## What was built
- **Monorepo**: pnpm workspaces (`apps/*`, `packages/*`, `evals`) + Turborepo tasks `dev`, `build`, `typecheck`, `generate`.
- **Strict TypeScript base** (`tsconfig.base.json`): `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `isolatedModules`, NodeNext modules. Every package extends it.
- **Packages** (skeletons, filled in later phases): `@harness/shared`, `@harness/sandbox`, `@harness/llm`, `@harness/db`, `@harness/worker`, `@harness/api`. `apps/web`, `evals/`, `scripts/` are placeholders.
- **Infra**: `docker-compose.yml` with `pgvector/pgvector:pg16` (host port **55432**) and `redis:7` (6379), both with health checks, bound to 127.0.0.1.
- **Database**: Prisma 6 in `packages/db` with `Run` and `Step` models and the `init` migration applied.
- **Tooling**: ESLint (flat config + typescript-eslint), Vitest (root config, one project per package), tsx for running TS.
- **Config**: `.env.example` (ANTHROPIC_API_KEY, E2B_API_KEY, DATABASE_URL, REDIS_URL, TEMPORAL_ADDRESS, JWT_SECRET), `.nvmrc` (22), `.gitattributes` (LF endings), `CLAUDE.md`.

## How it works
- Internal packages export their **TypeScript source** (`"exports": {".": "./src/index.ts"}`). No build step in dev: tsx runs it, `tsc --noEmit` checks it. A build step can be added when we deploy.
- `pnpm typecheck` → Turborepo runs `prisma generate` first (`typecheck` depends on `generate` and `^generate`), then `tsc` in every package in parallel.
- One `.env` at the repo root. Apps load it with Node's `--env-file-if-exists`; `prisma.config.ts` loads it with `process.loadEnvFile` (Prisma skips its own .env loading when a config file exists). No dotenv dependency.
- **Schema choices**
  - `Run.idempotencyKey` is unique: the same trigger delivered twice maps to one run.
  - `Step` has `@@unique([runId, index])`: `saveStep` can upsert on `runId:stepIndex`, so a retried activity never writes a duplicate step (rule 2).
  - `RunStatus` mirrors the `RunEvent` status union.

## Deviations from the spec (and why)
| Spec | Actual | Reason |
|---|---|---|
| latest TypeScript | `~6.0.3` | TS 7 (native port) is `latest`, but typescript-eslint supports `<6.1`. |
| Postgres on 5432 | host port 55432 | This machine has a native Postgres 17 service on 5432 and another project's DB on 5433. |
| — | `allowBuilds` in `pnpm-workspace.yaml` | pnpm 12 blocks install scripts by default; Prisma and esbuild need theirs. |
| — | `minimumReleaseAgeExclude` in `pnpm-workspace.yaml` | pnpm added it automatically: typescript-eslint 8.76.0 is newer than pnpm's minimum release age. Can be removed once that version is older. |

## How to test it
```bash
docker compose up -d --wait          # postgres + redis healthy
temporal server start-dev            # needs the Temporal CLI (winget install Temporal.TemporalCLI)
pnpm install
cp .env.example .env                 # first time only
pnpm db:migrate                      # applies the init migration
pnpm typecheck                       # 7 tasks successful
pnpm lint
pnpm test                            # passes with no tests yet
pnpm dev                             # worker + api placeholders print and keep running
```
Check tables: `docker compose exec postgres psql -U harness -d harness -c '\dt'` → `Run`, `Step`, `_prisma_migrations`.

**Windows PowerShell 5.1** has no `&&` and no `cp`. Equivalent:
```powershell
docker compose up -d --wait
pnpm install
Copy-Item .env.example .env          # first time only
pnpm db:migrate
pnpm typecheck; if ($?) { pnpm lint }; if ($?) { pnpm test }
docker compose exec postgres psql -U harness -d harness -c '\dt'
pnpm dev                             # long-running: stop with Ctrl+C
```

## Folder READMEs
[apps/web](../apps/web/README.md) · [evals](../evals/README.md) · [scripts](../scripts/README.md)
