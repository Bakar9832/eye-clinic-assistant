-- CreateEnum
CREATE TYPE "CareItemKind" AS ENUM ('DROPS', 'LID_CARE', 'COMPRESS', 'LENS_CARE', 'OTHER');

-- CreateEnum
CREATE TYPE "CarePlanStatus" AS ENUM ('DRAFT', 'SENT');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'CARE_PLAN_READY';

-- AlterTable
ALTER TABLE "clinic_settings" ADD COLUMN     "clinic_phone" TEXT NOT NULL DEFAULT '+92 51 0000 100',
ADD COLUMN     "emergency_phone" TEXT NOT NULL DEFAULT '+92 51 0000 199';

-- CreateTable
CREATE TABLE "care_items" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "CareItemKind" NOT NULL,
    "default_directions" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "care_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "care_plans" (
    "id" UUID NOT NULL,
    "appointment_id" UUID NOT NULL,
    "status" "CarePlanStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_staff_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "first_sent_at" TIMESTAMPTZ(3),
    "sent_at" TIMESTAMPTZ(3),
    "send_count" INTEGER NOT NULL DEFAULT 0,
    "first_opened_at" TIMESTAMPTZ(3),
    "dob_failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_at" TIMESTAMPTZ(3),

    CONSTRAINT "care_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "care_plan_items" (
    "id" UUID NOT NULL,
    "care_plan_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "care_item_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "directions" TEXT NOT NULL,

    CONSTRAINT "care_plan_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "care_items_code_key" ON "care_items"("code");

-- CreateIndex
CREATE UNIQUE INDEX "care_plans_appointment_id_key" ON "care_plans"("appointment_id");

-- CreateIndex
CREATE UNIQUE INDEX "care_plan_items_care_plan_id_position_key" ON "care_plan_items"("care_plan_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "care_plan_items_care_plan_id_care_item_id_key" ON "care_plan_items"("care_plan_id", "care_item_id");

-- AddForeignKey
ALTER TABLE "care_plans" ADD CONSTRAINT "care_plans_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_plans" ADD CONSTRAINT "care_plans_created_by_staff_id_fkey" FOREIGN KEY ("created_by_staff_id") REFERENCES "staff_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_plan_items" ADD CONSTRAINT "care_plan_items_care_plan_id_fkey" FOREIGN KEY ("care_plan_id") REFERENCES "care_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_plan_items" ADD CONSTRAINT "care_plan_items_care_item_id_fkey" FOREIGN KEY ("care_item_id") REFERENCES "care_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ===========================================================================
-- Hand-written rules below. "At least one item" can't be a row check; CarePlansService
-- enforces it. "At most eight" is the position range plus the unique position.
-- ===========================================================================

ALTER TABLE "care_items"
  ADD CONSTRAINT "care_items_code_format" CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,49}$'),
  ADD CONSTRAINT "care_items_name_length" CHECK (char_length("name") BETWEEN 1 AND 120),
  ADD CONSTRAINT "care_items_directions_length" CHECK (char_length("default_directions") BETWEEN 1 AND 300);

ALTER TABLE "care_plans"
  ADD CONSTRAINT "care_plans_version" CHECK ("version" >= 1),
  ADD CONSTRAINT "care_plans_dob_attempts" CHECK ("dob_failed_attempts" >= 0),
  -- Sent means it has been sent at least once, and a draft never has been.
  ADD CONSTRAINT "care_plans_sent_has_times" CHECK (
    ("status" = 'SENT') = ("sent_at" IS NOT NULL AND "first_sent_at" IS NOT NULL AND "send_count" >= 1)
  ),
  ADD CONSTRAINT "care_plans_draft_never_sent" CHECK ("status" = 'SENT' OR ("send_count" = 0 AND "version" = 1)),
  -- Only a sent plan can have been opened or locked.
  ADD CONSTRAINT "care_plans_opened_after_sent" CHECK ("first_opened_at" IS NULL OR "status" = 'SENT'),
  ADD CONSTRAINT "care_plans_locked_after_sent" CHECK ("locked_at" IS NULL OR "status" = 'SENT');

ALTER TABLE "care_plan_items"
  ADD CONSTRAINT "care_plan_items_position" CHECK ("position" BETWEEN 1 AND 8),
  ADD CONSTRAINT "care_plan_items_name_length" CHECK (char_length("name") BETWEEN 1 AND 120),
  ADD CONSTRAINT "care_plan_items_directions_length" CHECK (char_length("directions") BETWEEN 1 AND 300);

-- Phone numbers as people write them: digits, spaces, dashes, brackets, a leading +.
ALTER TABLE "clinic_settings"
  ADD CONSTRAINT "clinic_settings_clinic_phone" CHECK ("clinic_phone" ~ '^\+?[0-9][0-9 ()-]{5,29}$'),
  ADD CONSTRAINT "clinic_settings_emergency_phone" CHECK ("emergency_phone" ~ '^\+?[0-9][0-9 ()-]{5,29}$');
