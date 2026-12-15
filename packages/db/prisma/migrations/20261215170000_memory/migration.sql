-- Phase 7: layered memory.
ALTER TABLE "Run" ADD COLUMN "scratchpad" TEXT NOT NULL DEFAULT '',
                  ADD COLUMN "parentRunId" TEXT;

CREATE TABLE "MemoryFact" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "runId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MemoryFact_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MemoryFact_userId_idx" ON "MemoryFact"("userId");

-- 'simple' config: no language-specific stemming, so names, paths and code tokens match as written.
CREATE TABLE "MemoryEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "runId" TEXT,
    "text" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "search" tsvector GENERATED ALWAYS AS (to_tsvector('simple', "text")) STORED,
    CONSTRAINT "MemoryEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MemoryEvent_userId_occurredAt_idx" ON "MemoryEvent"("userId", "occurredAt");
CREATE INDEX "MemoryEvent_search_idx" ON "MemoryEvent" USING GIN ("search");
