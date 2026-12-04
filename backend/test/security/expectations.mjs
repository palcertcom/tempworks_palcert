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
  // Phase 1.3 (SEC-21): EMP-MASS-DELETEDAT-01 REMOVED after it XPASSed in the
  // full run (PATCH /employees/:id now takes the validated UpdateEmployeeDto). See doc 34/35.

  // ── Workflow / pipeline (TW-024 L1–L12) ─────────────────────────────────
  // Phase 1.2 (Package B): all 24 workflow entries (SEC-09 L1–L9 and L11,
  // SEC-28, SEC-33, SEC-34) were REMOVED after their invariants passed in the
  // full run with the tenant pilot OFF (XPASS; WF-LEGACY-TIMELINE-CROSS-01
  // after its 404 stopped echoing the requested id), then PASS once removed.
  // L10 (picker) is reachable again and covered by WF-PICKER-* (no XFAIL).
  // See docs/software2-improvements/28, 29, 30.

  // ── Notifications ──────────────────────────────────────────────────────
  // Phase 1.3 (Package B1/B2): NOTIF-FANOUT-CROSS-01, NOTIF-FANOUT-OWNER-01
  // (SEC-06), NOTIF-READ-CROSS-01 (SEC-29) and NOTIF-PREFS-MASS-01 (SEC-25)
  // REMOVED after all four XPASSed in the full run (recipients derived from
  // the subject's tenant; recipient-only read state; validated preferences).
  // See docs 34/35.

  // ── Attendance ─────────────────────────────────────────────────────────
  // Phase 1.3 (Package B4): ATT-CREATE-CROSS-01, ATT-BULKAPPLY-CROSS-01
  // (SEC-10) and ATT-INVALID-DATE-01 (SEC-22) REMOVED after all three XPASSed
  // in the full run (tenant gate before every mutation, pilot-independent;
  // strict calendar dates). See docs 34/35.

  // ── Recycle bin ────────────────────────────────────────────────────────
  // Phase 1.1-B: RB-LIST-CROSS-01, RB-RESTORE-CROSS-01 (SEC-07, DOCUMENT
  // paths) and RB-HARD-LIVE-01 (SEC-24 deletedAt guard) REMOVED (doc 21).

  // ── Compliance ─────────────────────────────────────────────────────────
  // Phase 1.1-B: COMP-ALERTS/EXPIRING/EMP-CROSS-01 (SEC-07) and
  // COMP-ALERT-UPDATE-CROSS-01 (SEC-32) REMOVED (doc 21).

  // ── Audit logs ─────────────────────────────────────────────────────────
  // Phase 1.3 (Package B6, SEC-30): LOG-LIST-CROSS-01 REMOVED after it XPASSed
  // in the full run (session-tenant predicate on list, stats, detail, export).

  // ── Reports ────────────────────────────────────────────────────────────
  // Phase 1.3 (Package B3, SEC-08): REP-PREVIEW-CROSS-01 and REP-RUN-CROSS-DATA-01
  // REMOVED after both XPASSed in the full run (mandatory engine-level tenant
  // predicate on every primary and joined table, flag-independent).
});
