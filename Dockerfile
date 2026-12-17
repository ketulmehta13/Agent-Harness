# syntax=docker/dockerfile:1
# One Dockerfile, one target per service, so the workspace is installed once and shared:
#   docker build --target api    -t harness-api .
#   docker build --target worker -t harness-worker .
#   docker build --target web    -t harness-web --build-arg NEXT_PUBLIC_API_URL=https://api.example.com .
# docker-compose.prod.yml builds all three. Internal packages ship TS source and run with tsx (see CLAUDE.md),
# so there is no separate compile step for api and worker.

FROM node:22-bookworm-slim AS base
# openssl: Prisma's query engine links against it. ca-certificates: outbound TLS (LLM APIs, E2B).
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app

# Dependencies: `pnpm fetch` needs only the lockfile, so this layer is cached until dependencies change.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm fetch --frozen-lockfile
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --offline
# The Linux query engine for this image (the lockfile's engines are per platform).
RUN pnpm --filter @harness/db generate

FROM deps AS api
ENV NODE_ENV=production API_PORT=4000
WORKDIR /app/apps/api
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# tsx is a root dev dependency (the workspace runs TS source with it), so it lives in the root node_modules.
CMD ["/app/node_modules/.bin/tsx", "src/index.ts"]

# The worker drives sandboxes. With SANDBOX=local it runs the docker CLI against the host's Docker
# (socket mounted by compose); agent commands still run only inside sandbox containers, never in this
# one (rule 3). With SANDBOX=e2b no Docker access is needed at all.
FROM deps AS worker
COPY --from=docker:29-cli /usr/local/bin/docker /usr/local/bin/docker
ENV NODE_ENV=production HEALTH_PORT=8081
WORKDIR /app/apps/worker
EXPOSE 8081
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.HEALTH_PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# tsx is a root dev dependency (the workspace runs TS source with it), so it lives in the root node_modules.
CMD ["/app/node_modules/.bin/tsx", "src/index.ts"]

# One-shot: apply Prisma migrations, then exit. Compose runs it before api and worker start.
FROM deps AS migrate
WORKDIR /app/packages/db
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

FROM deps AS web-build
# Baked in at build time (NEXT_PUBLIC_*): the browser calls this URL.
ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @harness/web build

FROM web-build AS web
ENV NODE_ENV=production
WORKDIR /app/apps/web
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node_modules/.bin/next", "start", "--port", "3000", "--hostname", "0.0.0.0"]
