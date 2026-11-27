-- CreateEnum
CREATE TYPE "DocumentType" AS ENUM ('invoice', 'lease', 'market_report');

-- CreateEnum
CREATE TYPE "VersionStatus" AS ENUM ('queued', 'extracting', 'extracted', 'failed', 'superseded');

-- CreateEnum
CREATE TYPE "RunOutcome" AS ENUM ('running', 'succeeded', 'failed', 'abandoned');

-- CreateEnum
CREATE TYPE "ChangeKind" AS ENUM ('new', 'unchanged', 'changed');

-- CreateEnum
CREATE TYPE "ReviewAction" AS ENUM ('approved', 'corrected');

-- CreateEnum
CREATE TYPE "ReviewOrigin" AS ENUM ('manual', 'carried_over');

-- CreateTable
CREATE TABLE "documents" (
    "id" TEXT NOT NULL,
    "type" "DocumentType" NOT NULL,
    "title" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_versions" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "status" "VersionStatus" NOT NULL DEFAULT 'queued',
    "storageKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "parsedText" TEXT,
    "failureReason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseExpiresAt" TIMESTAMP(3),
    "enqueuedAt" TIMESTAMP(3),
    "supersededById" TEXT,
    "baseVersionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extraction_runs" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "workerId" TEXT NOT NULL,
    "provider" TEXT,
    "model" TEXT,
    "prompt" JSONB,
    "rawResponse" JSONB,
    "error" TEXT,
    "outcome" "RunOutcome" NOT NULL DEFAULT 'running',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "extraction_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extracted_values" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "fieldType" TEXT NOT NULL,
    "rawValue" TEXT,
    "normalizedValue" JSONB,
    "evidenceQuote" TEXT,
    "evidenceStart" INTEGER,
    "evidenceEnd" INTEGER,
    "isGap" BOOLEAN NOT NULL DEFAULT false,
    "gapReason" TEXT,
    "changeKind" "ChangeKind" NOT NULL DEFAULT 'new',
    "previousValueId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "extracted_values_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "id" TEXT NOT NULL,
    "valueId" TEXT NOT NULL,
    "action" "ReviewAction" NOT NULL,
    "correctedRaw" TEXT,
    "correctedNormalized" JSONB,
    "note" TEXT,
    "origin" "ReviewOrigin" NOT NULL DEFAULT 'manual',
    "carriedFromReviewId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "document_versions_supersededById_key" ON "document_versions"("supersededById");

-- CreateIndex
CREATE INDEX "document_versions_status_enqueuedAt_idx" ON "document_versions"("status", "enqueuedAt");

-- CreateIndex
CREATE INDEX "document_versions_status_leaseExpiresAt_idx" ON "document_versions"("status", "leaseExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "document_versions_documentId_number_key" ON "document_versions"("documentId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "extraction_runs_versionId_attempt_key" ON "extraction_runs"("versionId", "attempt");

-- CreateIndex
CREATE UNIQUE INDEX "extracted_values_versionId_field_key" ON "extracted_values"("versionId", "field");

-- CreateIndex
CREATE INDEX "reviews_valueId_createdAt_idx" ON "reviews"("valueId", "createdAt");

-- AddForeignKey
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_supersededById_fkey" FOREIGN KEY ("supersededById") REFERENCES "document_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_baseVersionId_fkey" FOREIGN KEY ("baseVersionId") REFERENCES "document_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extraction_runs" ADD CONSTRAINT "extraction_runs_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_values" ADD CONSTRAINT "extracted_values_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_values" ADD CONSTRAINT "extracted_values_runId_fkey" FOREIGN KEY ("runId") REFERENCES "extraction_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extracted_values" ADD CONSTRAINT "extracted_values_previousValueId_fkey" FOREIGN KEY ("previousValueId") REFERENCES "extracted_values"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_valueId_fkey" FOREIGN KEY ("valueId") REFERENCES "extracted_values"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_carriedFromReviewId_fkey" FOREIGN KEY ("carriedFromReviewId") REFERENCES "reviews"("id") ON DELETE SET NULL ON UPDATE CASCADE;
