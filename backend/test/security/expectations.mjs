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
  // Phase 1.1-C: DOC-PUBLIC-UPLOAD-01 (SEC-15) and DOC-STORAGE-STATIC-UNAUTH-01
  // (the LOCAL static part of SEC-16) were REMOVED after both XPASSed in the
  // full run. SEC-16 itself stays OPEN (historical public-read remote objects,
  // personal images BD-46, fileUrl in responses BD-47). See doc 25.

  // ── Employees ───────────────────────────────────────────────────────────
  // Phase 1.2 (BD-05 / SEC-04): EMP-SEARCH-SCOPE-01/02 and EMP-DRIVERS-SCOPE-01/02
  // were REMOVED after all four XPASSed in the full run (the visibility scope
  // is now an AND-ed predicate that a search or the drivers filter can only
  // narrow). See doc 30.
  'EMP-MASS-DELETEDAT-01': x('SEC-21', 'FIELD_NOT_WRITABLE', { status: [200], details: { changed: ['deletedAt'] } },
    'employees.controller.ts (Partial<CreateEmployeeDto> body); employees.service.ts:419 data = {...dto}', 'PATCH /employees/:id body is not validated; deletedAt is mass-assignable', 'phase1.0r-observed'),

  // ── Workflow / pipeline (TW-024 L1–L12) ─────────────────────────────────
  // Phase 1.2 (Package B): all 24 workflow entries (SEC-09 L1–L9 and L11,
  // SEC-28, SEC-33, SEC-34) were REMOVED after their invariants passed in the
  // full run with the tenant pilot OFF (XPASS; WF-LEGACY-TIMELINE-CROSS-01
  // after its 404 stopped echoing the requested id), then PASS once removed.
  // L10 (picker) is reachable again and covered by WF-PICKER-* (no XFAIL).
  // See docs/software2-improvements/28, 29, 30.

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
