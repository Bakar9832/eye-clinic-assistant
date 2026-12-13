-- The appointment's status flow: BOOKED → CONFIRMED → CHECKED_IN → COMPLETED, plus
-- NO_SHOW and CANCELLED. The allowed moves live in code (src/appointments/status.ts).
ALTER TYPE "AppointmentStatus" ADD VALUE 'CONFIRMED' AFTER 'BOOKED';
ALTER TYPE "AppointmentStatus" ADD VALUE 'CHECKED_IN' AFTER 'CONFIRMED';
ALTER TYPE "AppointmentStatus" ADD VALUE 'NO_SHOW';

-- A missed appointment becomes a task for staff (Handoffs page). Placed first, so the
-- page's "kind descending" order still puts URGENT at the top and no-shows last.
ALTER TYPE "HandoffKind" ADD VALUE 'NO_SHOW' BEFORE 'HANDOFF';

-- When the patient arrived, for the day view.
ALTER TABLE "appointments" ADD COLUMN "checked_in_at" TIMESTAMPTZ(3);
