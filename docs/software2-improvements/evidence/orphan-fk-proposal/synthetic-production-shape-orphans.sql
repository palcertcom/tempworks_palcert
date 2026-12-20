set ON_ERROR_STOP 1
-- Synthetic existing parents for the non-orphan references (workflow, stages, approver).
INSERT INTO agencies (id, name, country, "contactPerson", email, phone, "updatedAt") VALUES ('syn-agency-1', 'Synthetic Agency', 'XX', 'Synthetic', 'synthetic@example.invalid', '000', now());
INSERT INTO roles (id, name, "updatedAt") VALUES ('syn-role-1', 'Synthetic Role', now());
INSERT INTO users (id, email, "passwordHash", "firstName", "lastName", "roleId", "agencyId", "updatedAt") VALUES ('syn-user-1', 'user1@example.invalid', 'x', 'Syn', 'User', 'syn-role-1', 'syn-agency-1', now());
INSERT INTO workflows (id, name) VALUES ('syn-wf-1', 'Synthetic workflow');
INSERT INTO workflow_stages (id, "workflowId", name, "order") SELECT 'syn-stage-'||g, 'syn-wf-1', 'Stage '||g, g FROM generate_series(1,6) g;
-- Synthetic: production shape (no FKs on these columns), rows whose parent ids exist nowhere.
INSERT INTO attendance_records (id, "employeeId", date, "updatedAt") SELECT 'syn-att-'||g, 'orph-emp-'||(1+(g-1)%5), DATE '1990-01-01'+g, now() FROM generate_series(1,152) g;
INSERT INTO candidate_workflow_assignments (id, "candidateId", "workflowId") SELECT 'syn-cwa-'||g, 'orph-cand-'||g, 'syn-wf-1' FROM generate_series(1,4) g;
INSERT INTO employee_stage_approvals (id, "employeeId", "stageId", "approvedById") SELECT 'syn-esa-'||g, 'orph-emp-'||(1+(g-1)%5), 'syn-stage-'||g, 'syn-user-1' FROM generate_series(1,6) g;
INSERT INTO employee_workflow_assignments (id, "employeeId", "workflowId") SELECT 'syn-ewa-'||g, 'orph-emp-'||g, 'syn-wf-1' FROM generate_series(1,3) g;
INSERT INTO employment_contracts ("employeeId", "documentId", "startDate") VALUES ('orph-emp-4', 'orph-doc-1', DATE '2020-01-01');
