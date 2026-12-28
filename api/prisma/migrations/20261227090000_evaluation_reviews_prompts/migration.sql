-- Evaluations, phase 2: prompt versions, and people's reviews of single conversations.
-- Adds three tables and one enum; changes no existing row.

-- CreateEnum
CREATE TYPE "EvaluationReviewVerdict" AS ENUM ('CORRECT', 'INCORRECT', 'INCONCLUSIVE');

-- CreateTable
CREATE TABLE "evaluation_prompt_versions" (
    "hash" TEXT NOT NULL,
    "variant" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "git_sha" TEXT,
    "written_at" TIMESTAMPTZ(3),
    "description" TEXT,

    CONSTRAINT "evaluation_prompt_versions_pkey" PRIMARY KEY ("hash")
);

-- CreateTable
CREATE TABLE "evaluation_reviews" (
    "id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "reviewer_staff_id" UUID,
    "reviewer_role" TEXT NOT NULL,
    "verdict" "EvaluationReviewVerdict" NOT NULL,
    "comment" TEXT,
    "failure_class" TEXT,
    "benchmark" BOOLEAN NOT NULL,
    "approved_outcome" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "evaluation_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evaluation_review_requests" (
    "id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "requested_by_staff_id" UUID,
    "why" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "evaluation_review_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "evaluation_reviews_attempt_id_created_at_idx" ON "evaluation_reviews"("attempt_id", "created_at");

-- CreateIndex
CREATE INDEX "evaluation_review_requests_attempt_id_idx" ON "evaluation_review_requests"("attempt_id");

-- AddForeignKey
ALTER TABLE "evaluation_reviews" ADD CONSTRAINT "evaluation_reviews_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "evaluation_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_reviews" ADD CONSTRAINT "evaluation_reviews_reviewer_staff_id_fkey" FOREIGN KEY ("reviewer_staff_id") REFERENCES "staff_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_review_requests" ADD CONSTRAINT "evaluation_review_requests_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "evaluation_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_review_requests" ADD CONSTRAINT "evaluation_review_requests_requested_by_staff_id_fkey" FOREIGN KEY ("requested_by_staff_id") REFERENCES "staff_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
