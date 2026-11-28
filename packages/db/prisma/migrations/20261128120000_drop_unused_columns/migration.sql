-- supersededById is derivable: only the newest version is ever in flight, so version N is always superseded by N+1.
ALTER TABLE "document_versions" DROP CONSTRAINT "document_versions_supersededById_fkey";
DROP INDEX "document_versions_supersededById_key";
ALTER TABLE "document_versions" DROP COLUMN "supersededById",
DROP COLUMN "sha256",
DROP COLUMN "byteSize";

ALTER TABLE "extraction_runs" DROP COLUMN "workerId";

-- A review is carried at most once: each version's values are compared against one base, and a base can't
-- serve two committed versions (uploading N+1 supersedes N before N can commit).
CREATE UNIQUE INDEX "reviews_carriedFromReviewId_key" ON "reviews"("carriedFromReviewId");
