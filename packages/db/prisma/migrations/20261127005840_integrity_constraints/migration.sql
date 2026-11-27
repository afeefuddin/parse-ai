-- DropIndex
DROP INDEX "document_versions_status_enqueuedAt_idx";

-- DropIndex
DROP INDEX "reviews_valueId_createdAt_idx";

-- AlterTable
ALTER TABLE "reviews" ADD COLUMN     "seq" SERIAL NOT NULL;

-- CreateIndex
CREATE INDEX "reviews_valueId_seq_idx" ON "reviews"("valueId", "seq");

-- Existing reviews get seq in their real order (SERIAL numbered them in physical order). The sequence is
-- already past every existing row, so it is not reset: a reset could hand out a number a concurrent insert holds.
UPDATE "reviews" r SET "seq" = o.rn
FROM (SELECT id, row_number() OVER (ORDER BY "createdAt", id) AS rn FROM "reviews") o
WHERE r.id = o.id;

-- Integrity invariants the worker/API rely on, enforced by the database too.
-- Attempt budget (attempts - attemptsAtLastRetry) can never go negative.
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_retry_baseline_check"
  CHECK ("attemptsAtLastRetry" >= 0 AND "attemptsAtLastRetry" <= "attempts");
-- A claim always carries a lease, and only claims do: an extracting row without one would be
-- invisible to the reconciler, i.e. stuck forever.
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_lease_check"
  CHECK (("status" = 'extracting') = ("leaseExpiresAt" IS NOT NULL));

-- A gap has a reason and nothing else; a value has both forms and in-bounds-looking evidence.
ALTER TABLE "extracted_values" ADD CONSTRAINT "extracted_values_shape_check" CHECK (
  ("isGap" AND "gapReason" IS NOT NULL
    AND "rawValue" IS NULL AND "normalizedValue" IS NULL
    AND "evidenceQuote" IS NULL AND "evidenceStart" IS NULL AND "evidenceEnd" IS NULL)
  OR (NOT "isGap" AND "gapReason" IS NULL
    AND "rawValue" IS NOT NULL AND "normalizedValue" IS NOT NULL AND jsonb_typeof("normalizedValue") <> 'null'
    AND "evidenceQuote" IS NOT NULL AND "evidenceStart" IS NOT NULL AND "evidenceEnd" IS NOT NULL
    AND "evidenceStart" >= 0 AND "evidenceEnd" > "evidenceStart")
);

-- A correction carries its value; an approval carries none. Carried reviews always name their source.
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_action_shape_check" CHECK (
  ("action" = 'corrected' AND "correctedRaw" IS NOT NULL AND "correctedNormalized" IS NOT NULL
    AND jsonb_typeof("correctedNormalized") <> 'null')
  OR ("action" = 'approved' AND "correctedRaw" IS NULL AND "correctedNormalized" IS NULL)
);
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_carry_source_check"
  CHECK (("origin" = 'carried_over') = ("carriedFromReviewId" IS NOT NULL));
