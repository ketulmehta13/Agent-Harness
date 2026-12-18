-- AlterEnum
ALTER TYPE "RunStatus" ADD VALUE 'TAKEN_OVER';

-- AlterTable
ALTER TABLE "Run" ADD COLUMN     "desktop" BOOLEAN NOT NULL DEFAULT false;

