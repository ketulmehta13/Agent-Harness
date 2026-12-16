# Agent-Harness

A durable, always-on AI agent harness with a web dashboard, built from scratch to learn AI infrastructure.

**Agent = model + harness.** The model reasons; the harness does everything else: context building, tool execution in an isolated sandbox, durability, limits, approvals and streaming.

## Architecture

```
Triggers (chat / cron / webhook / API / dashboard)
   → Router: normalize to RunRequest, dedupe via workflowId
   → Temporal workflow `agentWorkflow` (durable agent loop)
        buildContext → callLLM → authorize → runTool → check result → loop
   → Activities: LLMProvider · AgentSandbox (microVM) · Postgres · Redis
   → apps/web (Next.js) talks only to apps/api (REST + SSE)
```

## Stack

TypeScript (strict) · pnpm + Turborepo · Temporal · E2B / Docker sandboxes · Anthropic SDK · zod · PostgreSQL + Prisma · Redis · Express · Vitest · Next.js + Tailwind v4 + shadcn/ui

## Repo layout

| Path | What |
|---|---|
| `apps/worker` | Temporal worker: workflows, activities, tools |
| `apps/api` | Express control plane: runs, signals, SSE, webhooks, schedules |
| `apps/web` | Next.js dashboard + landing page |
| `packages/shared` | Shared types and zod schemas |
| `packages/sandbox` | `AgentSandbox` interface + implementations |
| `packages/llm` | `LLMProvider` interface + Claude provider |
| `packages/db` | Prisma schema + client |

## Getting started

Requires Node 22+, pnpm, Docker, and the [Temporal CLI](https://docs.temporal.io/cli).

```bash
cp .env.example .env          # then fill in your keys
docker compose up -d --wait   # Postgres (port 55432) + Redis
pnpm install
pnpm sandbox:build              # local sandbox image (python + git)
pnpm db:migrate
pnpm typecheck

# durable runs (Phase 3): three terminals
temporal server start-dev     # UI at http://localhost:8233
pnpm worker
pnpm start-run

# control-plane API (Phase 5), with the two above running
pnpm api                      # http://localhost:4000 (needs JWT_SECRET in .env)

# dashboard (Phase 9), with the API running
pnpm web                      # http://localhost:3000 (register, then start a run)
```

The dashboard calls the API at `NEXT_PUBLIC_API_URL` (default `http://localhost:4000`; set it in `apps/web/.env.local` if yours differs). The API's `WEB_ORIGIN` must match the dashboard's origin for CORS.

`pnpm test` needs Postgres running (`docker compose up -d`): the API tests use a separate `harness_test` database, created and migrated automatically.

### API

| Method | Path | |
|---|---|---|
| POST | `/auth/register`, `/auth/login` | `{email, password}` → `{token}` (JWT, send as `Authorization: Bearer`) |
| GET/POST/PATCH | `/agents`, `/agents/:id` | agent configs: name, systemPrompt, model, tools, maxSteps, allowOut |
| POST | `/runs` | `{task, agentId?, threadId?, idempotencyKey?, context?}`; same thread while running = a message |
| GET | `/runs?status=&agentId=&limit=&cursor=` · `/runs/:id` | list (cursor paging) · one run with steps and approvals |
| POST | `/runs/:id/messages` · `/runs/:id/approvals/:approvalId` · `/runs/:id/cancel` | `{text}` · `{approved}` · stop |
| GET | `/runs/:id/stream` | SSE, one RunEvent JSON per message (`?access_token=` for EventSource) |
| POST | `/webhooks/github` | `issues.opened` starts a run (needs `GITHUB_WEBHOOK_SECRET`, `GITHUB_WEBHOOK_AGENT_ID`) |
| GET/POST/DELETE | `/schedules`, `/schedules/:id` | `{task, agentId?, cron \| intervalSeconds}`, overlap policy SKIP |

To receive real GitHub webhooks locally, relay them with smee: `npx smee-client --target http://localhost:4000/webhooks/github` and use the printed smee.io URL as the repo webhook's payload URL (content type `application/json`, secret = `GITHUB_WEBHOOK_SECRET`, event: Issues).

## Progress

- [x] Phase 0: monorepo setup
- [x] Phase 1: bare agent loop (`pnpm demo:loop`)
- [x] Phase 2: E2B sandbox (`pnpm demo:e2b`)
- [x] Phase 3: durable loop with Temporal (`pnpm worker` + `pnpm start-run`)
- [x] Phase 4: human in the loop (`pnpm start-run --task git` + `pnpm approve-run <runId> yes|no`)
- [x] Phase 5: triggers and API (`pnpm api`)
- [x] Phase 6: context engineering (`pnpm start-run --task long`: compaction + continueAsNew)
- [x] Phase 7: memory and helpers (`pnpm start-run --task memory1|memory2|helper`)
- [x] Phase 8: always-on and evals (`pnpm evals`; reviewer model, `send_to_user`, idle sandbox pause)
- [x] Phase 9: dashboard (`pnpm web`: runs live with terminal and approvals, agents, schedules, settings)
- [x] Phase 10: landing page (`pnpm web`, then open `/`)
