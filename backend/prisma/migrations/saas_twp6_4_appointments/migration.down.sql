-- Phase 6 — GUARDED recovery script for saas_twp6_4_appointments.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_twp6_4_appointments';
-- and no appointment (or appointment history) exists: appointment identities,
-- their reminder history and audit history must never be removed by a
-- recovery. Roll forward instead. Visas, applicants and employees are never
-- touched. Run without psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_twp6_4_appointments' THEN
    RAISE EXCEPTION 'P6_4_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF (to_regclass('appointments') IS NOT NULL AND EXISTS (SELECT 1 FROM "appointments"))
     OR (to_regclass('appointment_events') IS NOT NULL AND EXISTS (SELECT 1 FROM "appointment_events")) THEN
    RAISE EXCEPTION 'P6_4_RECOVERY_REFUSED: appointments present; roll forward instead';
  END IF;
END $$;
DROP TABLE IF EXISTS "appointment_events";
DROP TABLE IF EXISTS "appointments";
COMMIT;
