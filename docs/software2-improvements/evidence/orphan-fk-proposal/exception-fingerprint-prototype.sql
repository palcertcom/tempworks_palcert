-- Prototype (proposal only): non-identifying fingerprint of the current violation set per exception FK.
WITH v AS (
  SELECT 'attendance_records_employeeId_fkey' con, r.id, r."employeeId" k, r."tenantId" tid FROM attendance_records r WHERE NOT EXISTS (SELECT 1 FROM employees p WHERE p.id = r."employeeId")
  UNION ALL SELECT 'candidate_workflow_assignments_candidateId_fkey', r.id, r."candidateId", r."tenantId" FROM candidate_workflow_assignments r WHERE NOT EXISTS (SELECT 1 FROM applicants p WHERE p.id = r."candidateId")
  UNION ALL SELECT 'employee_stage_approvals_employeeId_fkey', r.id, r."employeeId", NULL FROM employee_stage_approvals r WHERE NOT EXISTS (SELECT 1 FROM employees p WHERE p.id = r."employeeId")
  UNION ALL SELECT 'employee_workflow_assignments_employeeId_fkey', r.id, r."employeeId", r."tenantId" FROM employee_workflow_assignments r WHERE NOT EXISTS (SELECT 1 FROM employees p WHERE p.id = r."employeeId")
  UNION ALL SELECT 'employment_contracts_documentId_fkey', r.id::text, r."documentId", r."tenantId" FROM employment_contracts r WHERE r."documentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM documents p WHERE p.id = r."documentId")
  UNION ALL SELECT 'employment_contracts_employeeId_fkey', r.id::text, r."employeeId", r."tenantId" FROM employment_contracts r WHERE NOT EXISTS (SELECT 1 FROM employees p WHERE p.id = r."employeeId")
), h AS (
  SELECT con, k, tid, left(encode(sha256(convert_to(con || chr(31) || id || chr(31) || k, 'UTF8')), 'hex'), 32) rh FROM v
)
SELECT con, count(*) AS rows, count(DISTINCT k) AS missing_keys, count(*) FILTER (WHERE tid IS NULL) AS rows_null_tenant,
       encode(sha256(convert_to(string_agg(rh, ',' ORDER BY rh), 'UTF8')), 'hex') AS set_digest
FROM h GROUP BY con ORDER BY con;
