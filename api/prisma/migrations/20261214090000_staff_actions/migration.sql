-- Walk-in patients created by staff: an email or a phone number, at least one.
-- (Without an email a patient can't log in or get email reminders until one is added.)
ALTER TABLE "patients" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "patients" ADD COLUMN "phone" TEXT;
CREATE UNIQUE INDEX "patients_phone_key" ON "patients" ("phone");
ALTER TABLE "patients" ADD CONSTRAINT "patients_email_or_phone" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL);
-- Digits with an optional leading +, as the API stores it after removing spaces and dashes.
ALTER TABLE "patients" ADD CONSTRAINT "patients_phone_format" CHECK ("phone" IS NULL OR "phone" ~ '^\+?[0-9]{7,15}$');

-- Merging two visits into one: the other is cancelled and points at the one kept.
ALTER TABLE "appointments" ADD COLUMN "merged_into_id" UUID REFERENCES "appointments" ("id");
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_merged_is_cancelled"
  CHECK ("merged_into_id" IS NULL OR ("status" = 'CANCELLED' AND "merged_into_id" <> "id"));
