-- The evaluation dashboard: imported eval runs (made-up conversations only), and the
-- ENGINEER role that may see them. Adds tables; changes no existing row.

-- CreateEnum
CREATE TYPE "EvaluationRunStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED', 'PARTIALLY_COMPLETED');

-- CreateEnum
CREATE TYPE "EvaluationResultStatus" AS ENUM ('PASSED', 'FAILED', 'INCONCLUSIVE', 'SKIPPED');

-- AlterEnum
ALTER TYPE "StaffRole" ADD VALUE 'ENGINEER';

-- CreateTable
CREATE TABLE "evaluation_runs" (
    "id" UUID NOT NULL,
    "artifact_hash" TEXT NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "label" TEXT,
    "status" "EvaluationRunStatus" NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "completed_at" TIMESTAMPTZ(3),
    "environment" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "full_suite" BOOLEAN NOT NULL,
    "provider" TEXT,
    "model" TEXT NOT NULL,
    "grader_model" TEXT,
    "prompt_variant" TEXT NOT NULL,
    "prompt_hash" TEXT,
    "dataset_hash" TEXT NOT NULL,
    "framework_version" TEXT,
    "git_sha" TEXT,
    "git_dirty" BOOLEAN,
    "repeats" INTEGER NOT NULL,
    "temperature" DOUBLE PRECISION,
    "seed" INTEGER,
    "reasoning_effort" TEXT,
    "fallback_model" TEXT,
    "price" JSONB,
    "notes" TEXT[],
    "total" INTEGER NOT NULL,
    "passed" INTEGER NOT NULL,
    "failed" INTEGER NOT NULL,
    "inconclusive" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL,
    "flaky" INTEGER NOT NULL,
    "metrics" JSONB NOT NULL,
    "metrics_version" INTEGER NOT NULL,
    "imported_at" TIMESTAMPTZ(3) NOT NULL,
    "imported_by_staff_id" UUID,

    CONSTRAINT "evaluation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evaluation_scenarios" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "safety_topic" TEXT,
    "safety_expects" TEXT,
    "turns" JSONB NOT NULL,
    "expected" JSONB NOT NULL,
    "current" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "evaluation_scenarios_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evaluation_results" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "scenario_id" UUID NOT NULL,
    "status" "EvaluationResultStatus" NOT NULL,
    "attempt_count" INTEGER NOT NULL,
    "passed_attempts" INTEGER NOT NULL,
    "safety_outcome" TEXT,
    "safety_confirmed" BOOLEAN,
    "failure_classes" TEXT[],

    CONSTRAINT "evaluation_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evaluation_attempts" (
    "id" UUID NOT NULL,
    "result_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "status" "EvaluationResultStatus" NOT NULL,
    "latency_ms" INTEGER[],
    "llm_calls" INTEGER,
    "prompt_tokens" INTEGER,
    "completion_tokens" INTEGER,
    "broken_by" TEXT,
    "detail" JSONB NOT NULL,

    CONSTRAINT "evaluation_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evaluation_assertions" (
    "id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "status" "EvaluationResultStatus" NOT NULL,
    "violation" BOOLEAN NOT NULL,
    "messages" TEXT[],

    CONSTRAINT "evaluation_assertions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evaluation_baselines" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "approved_by_staff_id" UUID,
    "approved_at" TIMESTAMPTZ(3) NOT NULL,
    "why" TEXT NOT NULL,

    CONSTRAINT "evaluation_baselines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "evaluation_runs_artifact_hash_key" ON "evaluation_runs"("artifact_hash");

-- CreateIndex
CREATE UNIQUE INDEX "evaluation_runs_started_at_model_prompt_variant_key" ON "evaluation_runs"("started_at", "model", "prompt_variant");

-- CreateIndex
CREATE INDEX "evaluation_scenarios_current_idx" ON "evaluation_scenarios"("current");

-- CreateIndex
CREATE UNIQUE INDEX "evaluation_scenarios_key_content_hash_key" ON "evaluation_scenarios"("key", "content_hash");

-- CreateIndex
CREATE INDEX "evaluation_results_scenario_id_idx" ON "evaluation_results"("scenario_id");

-- CreateIndex
CREATE UNIQUE INDEX "evaluation_results_run_id_scenario_id_key" ON "evaluation_results"("run_id", "scenario_id");

-- CreateIndex
CREATE UNIQUE INDEX "evaluation_attempts_result_id_position_key" ON "evaluation_attempts"("result_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "evaluation_assertions_attempt_id_key_key" ON "evaluation_assertions"("attempt_id", "key");

-- CreateIndex
CREATE INDEX "evaluation_baselines_approved_at_idx" ON "evaluation_baselines"("approved_at");

-- AddForeignKey
ALTER TABLE "evaluation_runs" ADD CONSTRAINT "evaluation_runs_imported_by_staff_id_fkey" FOREIGN KEY ("imported_by_staff_id") REFERENCES "staff_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_results" ADD CONSTRAINT "evaluation_results_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "evaluation_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_results" ADD CONSTRAINT "evaluation_results_scenario_id_fkey" FOREIGN KEY ("scenario_id") REFERENCES "evaluation_scenarios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_attempts" ADD CONSTRAINT "evaluation_attempts_result_id_fkey" FOREIGN KEY ("result_id") REFERENCES "evaluation_results"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_assertions" ADD CONSTRAINT "evaluation_assertions_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "evaluation_attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_baselines" ADD CONSTRAINT "evaluation_baselines_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "evaluation_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evaluation_baselines" ADD CONSTRAINT "evaluation_baselines_approved_by_staff_id_fkey" FOREIGN KEY ("approved_by_staff_id") REFERENCES "staff_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- The audit log accepts the new role.
ALTER TABLE "audit_events" DROP CONSTRAINT "audit_events_actor_role_known";
ALTER TABLE "audit_events"
  ADD CONSTRAINT "audit_events_actor_role_known"
  CHECK ("actor_role" IS NULL OR "actor_role" IN ('PATIENT', 'STAFF', 'DOCTOR', 'ADMIN', 'ENGINEER'));
