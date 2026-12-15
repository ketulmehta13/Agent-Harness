# Local dev sandbox image: python:3.12-slim + git. Build once: pnpm sandbox:build
# The container runs with --network none, so anything the agent needs must be baked in here.
FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git \
 && rm -rf /var/lib/apt/lists/*

# Commits need an identity; safe.directory avoids "dubious ownership" errors on created repos.
RUN git config --system user.name "Harness Agent" \
 && git config --system user.email "agent@harness.local" \
 && git config --system init.defaultBranch main \
 && git config --system --add safe.directory '*'

WORKDIR /workspace
