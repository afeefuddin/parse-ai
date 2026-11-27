-- AlterTable
ALTER TABLE "document_versions" ADD COLUMN     "attemptsAtLastRetry" INTEGER NOT NULL DEFAULT 0;
