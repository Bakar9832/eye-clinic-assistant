-- Marks the rows `npm run demo-day` made, so it can find them again and never make them twice.
-- Null for every other row, and existing rows are not changed.
ALTER TABLE "appointments" ADD COLUMN "demo_key" TEXT;
ALTER TABLE "handoff_requests" ADD COLUMN "demo_key" TEXT;

CREATE UNIQUE INDEX "appointments_demo_key_key" ON "appointments"("demo_key");
CREATE UNIQUE INDEX "handoff_requests_demo_key_key" ON "handoff_requests"("demo_key");
