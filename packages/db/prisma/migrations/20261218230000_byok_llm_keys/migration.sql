-- AlterTable
ALTER TABLE "CostEntry" ADD COLUMN     "byok" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "LlmKey" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LlmKey_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LlmKey_userId_provider_key" ON "LlmKey"("userId", "provider");

-- AddForeignKey
ALTER TABLE "LlmKey" ADD CONSTRAINT "LlmKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

