// Declared EXPECTED FAILURES (known defects) for the production-mode baseline.
//
// REV-010: every entry is DEFECT-SPECIFIC. It names
//   sec        the finding in docs/software2-improvements/04 (SEC-xx)
//   invariant  the exact security invariant the test checks; the test must
//              throw a SecurityViolation with THIS invariant name
//   signature  the expected failure signature:
//                status:   HTTP status(es) of the governing request
//                details:  detail values that must be EQUAL
//                includes: detail arrays that must CONTAIN these items
//   evidence   where the defect is in the code (doc 04) and how it was observed
//   reason     one line: why the invariant fails
//   basis      'phase0-static' (in 04 since Phase 0) | 'phase1.0-observed'
//              (first observed by this suite) | 'phase1.0r-observed'
//
// Only a SecurityViolation that matches ALL of this is an XFAIL. An HTTP 5xx,
// throttling, a malformed response, a network error, a fixture problem, a
// failing positive setup step or any other assertion is NEVER counted as a
// reproduced defect (lib/classify.mjs). Entries never change an assertion.
// When a later slice fixes a defect, its entry is REMOVED in that slice.
//
// Counting: several tests can reproduce the SAME finding (e.g. SEC-05 is
// reproduced by six document mutation tests). The number of XFAIL outcomes is
// therefore NOT the number of vulnerabilities; the runner reports both.
const OK2 = [200, 201];
const x = (sec, invariant, signature, evidence, reason, basis = 'phase0-static') =>
  Object.freeze({ sec, invariant, signature: Object.freeze(signature), evidence, reason, basis });

const ROW = 'FOREIGN_ROW_UNCHANGED';
const LEAK = 'NO_FOREIGN_DATA';
const WRITE = 'NO_FOREIGN_WRITE';

export const EXPECTED_FAILURES = Object.freeze({
  // ── Authentication / session tenant ────────────────────────────────────
  // Phase 1.1-A: the 12 entries for SEC-01 (3), SEC-12 (5), SEC-23 (2) and
  // SEC-27 (2) were REMOVED after their invariants passed in the full run
  // (XPASS, then PASS once removed). See docs/software2-improvements/17.

  // ── Documents ───────────────────────────────────────────────────────────
  // Phase 1.1-B: 19 document entries (SEC-02 incl. storage (iii), SEC-05,
  // SEC-07, SEC-14, SEC-18, SEC-31) were REMOVED after their invariants passed
  // in the full run (XPASS, then PASS once removed). SEC-15 and SEC-16 remain.
  // See docs/software2-improvements/21.
  'DOC-PUBLIC-UPLOAD-01': x('SEC-15', 'PUBLIC_UPLOAD_REQUIRES_APPLICATION_TOKEN', { status: [201], details: { created: 1 } },
    'documents.controller.ts:134-160; documents.service.ts:651-801', 'public upload attaches files to any applicant UUID'),
  'DOC-STORAGE-STATIC-UNAUTH-01': x('SEC-16', 'FILES_REQUIRE_AUTHORIZATION', { status: [200] },
    'main.ts:705 express.static(/uploads)', 'local /uploads is served statically without authentication', 'phase0-static'),

  // ── Employees ───────────────────────────────────────────────────────────
  'EMP-SEARCH-SCOPE-01': x('SEC-04', 'SCOPE_NOT_WIDENED', { includes: { extra: ['E_B1', 'E_B2', 'E_B3', 'E_NULL'] } },
    'employees.service.ts:109-150 (L120 vs L126)', 'search overwrites where.OR and widens the HR Manager scope'),
  'EMP-SEARCH-SCOPE-02': x('SEC-04', 'SCOPE_NOT_WIDENED', { includes: { extra: ['E_B1', 'E_A1'] } },
    'employees.service.ts:109-150', 'search overwrites where.OR and widens the partner-agency scope'),
  'EMP-DRIVERS-SCOPE-01': x('SEC-04', 'SCOPE_NOT_WIDENED', { includes: { extra: ['E_B2'] } },
    'employees.service.ts:~145', 'driversOnly appends to where.OR and widens the partner-agency scope'),
  'EMP-DRIVERS-SCOPE-02': x('SEC-04', 'SCOPE_NOT_WIDENED', { includes: { extra: ['E_B2'] } },
    'employees.service.ts:~145', 'driversOnly widens the HR Manager scope too'),
  'EMP-MASS-DELETEDAT-01': x('SEC-21', 'FIELD_NOT_WRITABLE', { status: [200], details: { changed: ['deletedAt'] } },
    'employees.controller.ts (Partial<CreateEmployeeDto> body); employees.service.ts:419 data = {...dto}', 'PATCH /employees/:id body is not validated; deletedAt is mass-assignable', 'phase1.0r-observed'),

  // ── Workflow / pipeline (TW-024 L1–L12) ─────────────────────────────────
  'WF-LIST-CROSS-01': x('SEC-09 L1', LEAK, { status: [200], details: { leaked: ['WF_B'] } }, 'pipeline.service.ts:158-216', 'workflow list is unscoped with the pilot off'),
  'WF-BYID-CROSS-01': x('SEC-09 L2', LEAK, { details: { leaked: ['/', '/board', '/candidates', '/stats'] } }, 'pipeline.service.ts:199-226', 'board/candidates/stats by id are unscoped'),
  'WF-STAGE-DETAILS-CROSS-01': x('SEC-09 L3', 'ACCESS_DENIED', { status: [200] }, 'pipeline.service.ts:1651-1700', 'stage details are unscoped'),
  'WF-CAND-ASSIGN-CROSS-01': x('SEC-09 L4', LEAK, { status: [200], details: { leaked: ['ASG_B'] } }, 'pipeline.service.ts getCandidateAssignments', 'candidate assignments have no tenant gate'),
  'WF-NOTE-ADD-CROSS-01': x('SEC-09 L5', WRITE, { status: [201], details: { created: 1 } }, 'pipeline.service.ts:1538-1552', 'stage notes are added without tenant check'),
  'WF-NOTE-DEL-CROSS-01': x('SEC-09 L5', ROW, { status: [200], details: { changed: ['deletedAt'] } }, 'pipeline.service.ts deleteNote', 'stage notes are deleted without tenant check'),
  'WF-ASSIGN-DEL-CROSS-01': x('SEC-09 L6', ROW, { status: [200] }, 'pipeline.service.ts removeCandidateAssignment', 'assignment delete without tenant check'),
  'WF-EMP-READ-CROSS-01': x('SEC-09 L7', LEAK, { status: [200], details: { leaked: ['EWA_B1'] } }, 'pipeline.service.ts:1092-1120 getEmployeeWorkflows', 'legacy employee workflow read has no tenant check', 'phase1.0r-observed'),
  'WF-EMP-APPROVE-CROSS-01': x('SEC-09 L7', WRITE, { status: [201], details: { created: 1 } }, 'pipeline.service.ts:1122-1140 approveEmployeeStage', 'legacy employee stage approval has no tenant or approver check', 'phase1.0r-observed'),
  'WF-EMP-REMOVE-CROSS-01': x('SEC-09 L7', ROW, { status: [200], details: { changed: ['(row removed)'] } }, 'pipeline.service.ts:1190-1200 removeEmployeeWorkflow', 'legacy employee workflow removal has no tenant check', 'phase1.0r-observed'),
  'WF-REORDER-CROSS-01': x('SEC-09 L8', ROW, { status: [200], details: { changed: ['rows'] } }, 'pipeline.service.ts reorderStages', 'stage reorder accepts stage ids of another workflow'),
  'WF-ASSIGN-STAMP-01': x('SEC-09 L9', 'TENANT_STAMPED', { details: { stampedTenant: 'null' } }, 'pipeline.service.ts:685 assignCandidate', 'new assignments are not tenant-stamped'),
  // WF-PICKER-SEARCH-CROSS-01 (SEC-09 L10) withdrawn after run 1: the route is shadowed by
  // GET /workflows/:id, so L10 is latent and not reproducible over HTTP (tripwire WF-PICKER-ROUTE-01).
  'WF-LEGACY-PEOPLE-CROSS-01': x('SEC-09 L11', LEAK, { status: [200], details: { leaked: ['E_B1'] } }, 'workflow.service.ts:240-300', 'legacy stage people list is unscoped with the pilot off', 'phase1.0r-observed'),
  'WF-LEGACY-TIMELINE-CROSS-01': x('SEC-09 L11', LEAK, { status: [200], includes: { leaked: ['E_B1'] } }, 'workflow.service.ts:218-238', 'legacy timeline is unscoped with the pilot off', 'phase1.0r-observed'),
  'WF-LEGACY-OVERVIEW-CROSS-01': x('SEC-09 L11', LEAK, { status: [200], details: { count: 2 } }, 'workflow.service.ts:81-111', 'legacy overview counts every tenant', 'phase1.0r-observed'),
  'WF-ASSIGN-CROSS-01': x('SEC-28', 'NO_CROSS_TENANT_LINK', { status: [201], details: { created: 1 } }, 'pipeline.service.ts:685 assignCandidate', 'a tenant-B candidate can be assigned to a tenant-A workflow', 'phase1.0-observed'),
  'WF-ADVANCE-CROSS-01': x('SEC-28', ROW, { status: [201], details: { changed: ['rows'] } }, 'pipeline.service.ts:1289 advanceToStage', 'a tenant-B assignment can be advanced by a tenant-A user', 'phase1.0-observed'),
  'WF-FLAG-CROSS-01': x('SEC-28', ROW, { status: [200], details: { changed: ['flagged'] } }, 'pipeline.service.ts:1556 toggleProgressFlag', 'tenant-B stage progress can be flagged by a tenant-A user', 'phase1.0-observed'),
  'WF-STAGE-UPDATE-CROSS-01': x('SEC-28', ROW, { status: [200], details: { changed: ['name'] } }, 'pipeline.service.ts:580 updateStage', 'tenant-B stage can be renamed by a tenant-A user', 'phase1.0-observed'),
  'WF-UPDATE-CROSS-01': x('SEC-28', ROW, { status: [200], details: { changed: ['name'] } }, 'pipeline.service.ts:388 updateWorkflow', 'tenant-B workflow can be renamed by a tenant-A user', 'phase1.0-observed'),
  'WF-APPROVE-XTENANT-CONFIGURED-01': x('SEC-28', 'APPROVAL_REQUIRES_TENANT_MEMBERSHIP', { status: [201], details: { created: 1 } },
    'pipeline.service.ts:1610-1650 submitApproval (approver list only; tenant gate pilot-only)', 'a user without membership in the progress tenant can approve when present in the approver list', 'phase1.0r-observed'),
  'WF-APPROVE-XTENANT-GATE-01': x('SEC-28', 'APPROVAL_GATE_COUNTS_ONLY_TENANT_MEMBERS', { status: [201], details: { advanced: true } },
    'pipeline.service.ts:1289-1360 advanceToStage (counts approvals by listed approvers)', 'a non-member\'s approval satisfies the tenant-B approval gate', 'phase1.0r-observed'),
  'WF-APPROVER-CONFIG-FOREIGN-01': x('SEC-34', 'APPROVERS_ARE_TENANT_MEMBERS', { status: [200], details: { stored: true } },
    'pipeline.service.ts:580-620 updateStage (approverUserIds stored without membership check)', 'stage approver lists accept users without membership in the workflow tenant', 'phase1.0r-observed'),
  'WF-APPROVAL-BYPASS-COMPLETE-01': x('SEC-33', 'APPROVAL_GATE_ENFORCED', { status: [200], details: { path: 'patch-progress', completed: true, advanced: true } },
    'pipeline.service.ts:1471-1535 updateProgress (no approval check); advanceToStage gate keys on the IN_PROGRESS source stage', 'PATCH progress {status: COMPLETED} skips the approval gate, after which advance is allowed', 'phase1.0r-observed'),

  // ── Notifications ──────────────────────────────────────────────────────
  'NOTIF-FANOUT-CROSS-01': x('SEC-06', 'RECIPIENTS_IN_OWNER_TENANT', { includes: { leaked: ['U_B_HR', 'U_B_SYSADMIN'] } }, 'notifications.service.ts:62-68,89-92,1522-1595', 'document notifications go to SA/HRM/CO users in every tenant'),
  'NOTIF-FANOUT-OWNER-01': x('SEC-06', 'RECIPIENTS_IN_OWNER_TENANT', { includes: { leaked: ['U_A_HR', 'U_A_SYSADMIN'] } }, 'as NOTIF-FANOUT-CROSS-01', 'recipients are not derived from the document owner\'s tenant'),
  'NOTIF-READ-CROSS-01': x('SEC-29', ROW, { status: [200], details: { changed: ['isRead'] } }, 'notifications.service.ts:440 markAsRead', 'PATCH /notifications/:id/read does not check the recipient', 'phase1.0-observed'),
  'NOTIF-PREFS-MASS-01': x('SEC-25', ROW, { status: [200], details: { changed: ['rows'] } }, 'notifications.service.ts:606-611', 'updatePreferences passes non-matrix keys (userId) into the update'),

  // ── Attendance ─────────────────────────────────────────────────────────
  'ATT-CREATE-CROSS-01': x('SEC-10', WRITE, { status: [201], details: { created: 1 } }, 'attendance.controller.ts:92; attendance.service.ts:229-237', 'attendance create does not thread the caller; no tenant check'),
  'ATT-BULKAPPLY-CROSS-01': x('SEC-10', WRITE, { status: [201], details: { created: 1 } }, 'attendance.controller.ts:111; attendance.service.ts:1815-1816', 'bulk-apply parent gate is legacy (no tenant check) with the pilot off', 'phase0-static'),
  'ATT-INVALID-DATE-01': x('SEC-22', 'INVALID_DATE_REJECTED', { status: [201], details: { storedAs: ['2026-03-02'] } }, 'attendance.service.ts:540-551', 'an overflow date (Feb 30) passes validation and is stored as March'),

  // ── Recycle bin ────────────────────────────────────────────────────────
  // Phase 1.1-B: RB-LIST-CROSS-01, RB-RESTORE-CROSS-01 (SEC-07, DOCUMENT
  // paths) and RB-HARD-LIVE-01 (SEC-24 deletedAt guard) REMOVED (doc 21).

  // ── Compliance ─────────────────────────────────────────────────────────
  // Phase 1.1-B: COMP-ALERTS/EXPIRING/EMP-CROSS-01 (SEC-07) and
  // COMP-ALERT-UPDATE-CROSS-01 (SEC-32) REMOVED (doc 21).

  // ── Audit logs ─────────────────────────────────────────────────────────
  'LOG-LIST-CROSS-01': x('SEC-30', LEAK, { status: [200], details: { leaked: ['AL_B1'] } }, 'logs.controller.ts:18-20; logs.service.ts:115', 'GET /logs returns other tenants\' audit entries to a tenant HR Manager', 'phase1.0-observed'),

  // ── Reports ────────────────────────────────────────────────────────────
  'REP-PREVIEW-CROSS-01': x('SEC-08', LEAK, { status: [201], details: { leaked: ['D_B1'] } }, 'reports.service.ts:43-57,175-480', 'legacy report engine has no tenant predicate for document sources'),
  'REP-RUN-CROSS-DATA-01': x('SEC-08', LEAK, { status: [200, 201], details: { leaked: ['D_B1'] } }, 'reports.service.ts run → executeReport', 'saved-report execution uses the same unscoped engine', 'phase0-static'),
});
