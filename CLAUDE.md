# Agent Harness

Durable, always-on AI agent harness + web dashboard. Agent = model + harness: the model reasons, the harness does everything else.
Owner is a senior full-stack dev (MERN/TS) learning AI infra: explain non-obvious decisions in brief code comments, skip basics.

## Working agreement
- One phase at a time. Start of phase: short plan (files to create/change), wait for OK. End of phase: run typecheck, lint, tests; give exact verify commands; write the phase doc `phase-N.md` OUTSIDE the repo in `C:\Users\ketul\Documents\Agent-Harness-docs\` (never a `docs/` folder in the project or on GitHub); commit + push; STOP. Hand over all phase docs at the end of the project.
- No future-phase features. No agent frameworks (LangChain, LangGraph, ...).
- Ask before adding any dependency not in the stack below. If an SDK API differs from the spec, say so and propose a fix; don't guess.
- Small, readable files.

## Stack (don't change without asking)
TypeScript strict, Node 22+, pnpm workspaces + Turborepo, Temporal TS SDK, E2B (behind `AgentSandbox`), Anthropic SDK + Groq free tier via OpenAI-compatible fetch provider (both behind `LLMProvider`, chosen by `LLM_PROVIDER` in .env), zod, Postgres + Prisma 6 (+pgvector later), Redis pub/sub, Express, Vitest.
Approved extras: tsx, eslint + typescript-eslint, @types/node. Roadmap (dependency adds pre-approved by the owner, listed in the final report): @opentelemetry/{api,sdk-trace,resources,exporter-trace-otlp-http} (worker tracing). Env via Node's built-in `--env-file` / `process.loadEnvFile` (no dotenv).
Frontend (Phase 9+): Next.js App Router, Tailwind v4, shadcn/ui, React Bits, MotionSites MCP, motion, lucide-react, TanStack Query, SSE, xterm.js, next-themes, react-markdown (agent answers; no raw HTML). Archly theme spec lives in the original brief.

Version notes: `@swc/core` overridden to 1.16.2 in pnpm-workspace.yaml (newer Windows builds refuse to load on this machine; used by Temporal's workflow bundler). TypeScript pinned to ~6.0 (typescript-eslint supports <6.1; TS 7 not yet). TS 6 defaults `types` to [], so `types: ["node"]` is set in tsconfig.base.json.

## Layout
- `apps/worker` Temporal worker (workflows/, activities/, tools/) · `apps/api` Express control plane · `apps/web` Next.js
- `packages/shared` types + zod schemas · `packages/sandbox` AgentSandbox impls · `packages/llm` LLMProvider impls · `packages/db` Prisma
- `evals/` (`cases.ts` = task + checker each, `run.ts` = runner with its own worker on the `evals` queue), `scripts/`, `skills/` (markdown playbooks listed in the system prompt, loaded with `read_skill`)
- Internal packages export TS source directly (`"exports": {".": "./src/index.ts"}`); run with tsx. Relative imports use `.js` extensions (NodeNext).

## Non-negotiable harness rules
1. Temporal determinism: no I/O, Date.now(), Math.random() or Node APIs in workflow code. All side effects in activities via proxyActivities with explicit timeouts + retry policies.
2. Idempotency: side-effecting activities take key `runId:stepIndex` and are safe to run twice.
3. Never execute agent-generated commands on the host. Dev = LocalDockerSandbox, else E2B. Network deny-all except allowlist.
4. Secrets never in model context or frontend; inject into sandbox env only when a tool needs them.
5. Untrusted content (webhooks, web pages, emails, files) wrapped in `<untrusted_content source="...">`; never instructions.
6. Tool output to model truncated at 10,000 chars; longer output written to a sandbox file, path returned.
7. Every run has max steps (default 30), max tokens/cost, max wall time.
8. `irreversible` tools need an approval signal; timeout = blocked.
9. Prompt cache order: tools -> system -> summary/first message stable; history append-only; time + change notes only in newest message.

## Commands
- `docker compose up -d` (Postgres pgvector:pg16 + Redis 7; `--profile tracing` adds Jaeger on :16686, use with TRACING=otlp) · `temporal server start-dev`
- Whole stack in containers: `docker compose -f docker-compose.prod.yml up -d --build` (root `Dockerfile` targets api/worker/web/migrate; `--profile tracing`/`--profile ollama` optional; `*_HOST_PORT` moves ports to run beside the dev stack). API `/health` + `/health/ready`, worker `/health` on `HEALTH_PORT`. Web on Vercel: `apps/web/vercel.json`.
- `pnpm install` · `pnpm dev` · `pnpm typecheck` · `pnpm lint` · `pnpm test`
- `pnpm db:migrate` (prisma migrate dev) · `pnpm db:generate`
- `pnpm demo:e2b [repo-url]` (Phase 2 demo: clone + test a repo in E2B; needs E2B_API_KEY + an LLM key)
- `SANDBOX=local|e2b` in .env picks the sandbox for `pnpm demo:loop`
- `pnpm worker` (Temporal worker; needs `temporal server start-dev`) · `pnpm start-run [--task ...|git|long|memory1|memory2|helper] [--key ...]` (start a durable run, stream events from Redis; `long` = Phase 6 compaction demo, `memory1`→`memory2` and `helper` = Phase 7 demos)
- `pnpm api` (Express control plane on :4000; needs JWT_SECRET) · `pnpm web` (Next.js dashboard on :3000; `NEXT_PUBLIC_API_URL` defaults to http://localhost:4000) · GitHub webhooks locally: `npx smee-client --target http://localhost:4000/webhooks/github`
- `pnpm test` needs Postgres up: API tests use the `harness_test` DB (migrated by apps/api/test/global-setup.ts)
- `pnpm evals [name ...]` (runs the evals live, prints the pass rate, exit 1 on any failure; needs Temporal, Docker, Postgres, Redis, LLM key)
- `pnpm approve-run <runId> yes|no` (answer a pending approval; `pnpm approve` is pnpm's own command) · `pnpm sandbox:build` (harness-sandbox image: python:3.12-slim + git) · `pnpm sandbox:build:desktop` (harness-desktop: + Xvfb, x11vnc, Chromium; for desktop runs with a live view)
- `pnpm demo:loop` (Phase 1 demo: needs Docker + GROQ_API_KEY, or LLM_PROVIDER=claude + ANTHROPIC_API_KEY)
- `.env` at repo root (copy `.env.example`).

## Phase log
Phase docs live outside the repo in `C:\Users\ketul\Documents\Agent-Harness-docs\` (phase-0.md … phase-10.md done; crash-test.md and frontend-components.md there too).
## Git rules
- Never add "Co-Authored-By", "Generated with Claude Code", "Claude-Session", or any other AI attribution, trailer, footer or emoji credit to commits, PR titles, PR descriptions, code comments, README or any repo text.
- Write commit messages as plain conventional commits (feat:, fix:, docs:, test:, refactor:, chore:) with a short summary and an optional body. No trailers.
