-- AlterTable
ALTER TABLE "Step" ADD COLUMN     "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "dailyBudgetUsd" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "CostEntry" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT,
    "kind" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "cacheReadTokens" INTEGER NOT NULL,
    "cacheWriteTokens" INTEGER NOT NULL,
    "costUsd" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CostEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CostEntry_key_key" ON "CostEntry"("key");

-- CreateIndex
CREATE INDEX "CostEntry_userId_createdAt_idx" ON "CostEntry"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "CostEntry_runId_idx" ON "CostEntry"("runId");
