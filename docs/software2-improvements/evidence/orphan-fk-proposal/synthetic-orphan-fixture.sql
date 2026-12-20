\set ON_ERROR_STOP 1
-- Synthetic reproduction of the six confirmed orphan distributions (167 rows, 10 missing parents:
-- 5 employees, 4 candidates, 1 document). Rows are copies of a seeded row with new ids; the
-- referenced ids exist nowhere. Constraints are then re-created NOT VALID (proposal simulation).
CREATE OR REPLACE FUNCTION pg_temp.orphan(t text, fk text, con text, n int, keys text[], extra jsonb DEFAULT '{}') RETURNS int LANGUAGE plpgsql AS $$
DECLARE def text; i int; patch jsonb;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conname = con;
  EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, con);
  FOR i IN 1..n LOOP
    patch := jsonb_build_object('id', format('orph-%s-%s', t, i), fk, keys[1 + (i - 1) % array_length(keys, 1)]) || coalesce(extra -> (i::text), '{}'::jsonb);
    EXECUTE format('INSERT INTO %1$I SELECT (jsonb_populate_record(NULL::%1$I, to_jsonb(r) || $1)).* FROM (SELECT * FROM %1$I ORDER BY id LIMIT 1) r', t) USING patch;
  END LOOP;
  EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I %s NOT VALID', t, con, def);
  RETURN n;
END $$;
SELECT pg_temp.orphan('attendance_records', 'employeeId', 'attendance_records_employeeId_fkey', 152, ARRAY['orph-emp-1','orph-emp-2','orph-emp-3','orph-emp-4','orph-emp-5'],
  (SELECT jsonb_object_agg(g::text, jsonb_build_object('date', (DATE '1990-01-01' + g)::text)) FROM generate_series(1,152) g));
SELECT pg_temp.orphan('candidate_workflow_assignments', 'candidateId', 'candidate_workflow_assignments_candidateId_fkey', 4, ARRAY['orph-cand-1','orph-cand-2','orph-cand-3','orph-cand-4']);
SELECT pg_temp.orphan('employee_stage_approvals', 'employeeId', 'employee_stage_approvals_employeeId_fkey', 6, ARRAY['orph-emp-1','orph-emp-2','orph-emp-3','orph-emp-4','orph-emp-5'],
  jsonb_build_object('6', jsonb_build_object('stageId', (SELECT id FROM workflow_stages ORDER BY id DESC LIMIT 1))));
SELECT pg_temp.orphan('employee_workflow_assignments', 'employeeId', 'employee_workflow_assignments_employeeId_fkey', 3, ARRAY['orph-emp-1','orph-emp-2','orph-emp-3']);
SELECT pg_temp.orphan('employment_contracts', 'documentId', 'employment_contracts_documentId_fkey', 1, ARRAY['orph-doc-1']);
SELECT pg_temp.orphan('employment_contracts', 'employeeId', 'employment_contracts_employeeId_fkey', 1, ARRAY['orph-emp-4'], '{"1": {"id": "orph-employment_contracts-emp-1"}}');
SELECT conname, convalidated FROM pg_constraint WHERE NOT convalidated AND connamespace = 'public'::regnamespace ORDER BY 1;
