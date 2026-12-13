-- The front-desk role is now called STAFF, to match the four roles of the permission map
-- (PATIENT, STAFF, DOCTOR, ADMIN). Renaming the enum value keeps every existing row.
ALTER TYPE "StaffRole" RENAME VALUE 'RECEPTION' TO 'STAFF';
