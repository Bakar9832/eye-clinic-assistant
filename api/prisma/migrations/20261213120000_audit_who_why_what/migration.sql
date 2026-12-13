-- The audit log gains: the actor's role, where the action came from, the reason given,
-- and the entity's safe state before and after the change.
-- Rows written before this migration keep NULL in the new columns: the log is
-- append-only, so they are never back-filled.
CREATE TYPE "AuditSource" AS ENUM ('WEB', 'AGENT', 'STAFF', 'SYSTEM');

ALTER TABLE "audit_events"
  ADD COLUMN "actor_role" TEXT,
  ADD COLUMN "source" "AuditSource",
  ADD COLUMN "reason" TEXT,
  ADD COLUMN "before" JSONB,
  ADD COLUMN "after" JSONB;

ALTER TABLE "audit_events"
  ADD CONSTRAINT "audit_events_actor_role_known"
  CHECK ("actor_role" IS NULL OR "actor_role" IN ('PATIENT', 'STAFF', 'DOCTOR', 'ADMIN'));

-- The admin page filters by time, action and entity.
CREATE INDEX "audit_events_at_idx" ON "audit_events" ("at");
CREATE INDEX "audit_events_action_at_idx" ON "audit_events" ("action", "at");

-- UPDATE and DELETE are already blocked per row. TRUNCATE skips row triggers, so it
-- gets its own statement-level trigger.
CREATE TRIGGER "audit_events_no_truncate"
  BEFORE TRUNCATE ON "audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_append_only();
