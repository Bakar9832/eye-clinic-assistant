-- A number that only goes up, so the log has one order even when two entries share a
-- millisecond, and the admin page can page through it with a stable cursor.
-- (ALTER TABLE fills existing rows without firing the row-level UPDATE trigger.)
ALTER TABLE "audit_events" ADD COLUMN "seq" BIGSERIAL NOT NULL;
CREATE UNIQUE INDEX "audit_events_seq_key" ON "audit_events" ("seq");
