// Declared EXPECTED FAILURES for the Phase 1.0 production-mode baseline.
//
// Rules (Phase 1.0 review, §6):
//   * an entry may only name a defect already documented in
//     docs/software2-improvements/04 (SEC-01…SEC-26) — `basis: 'phase0-static'` —
//     or one first observed by this suite, added to 04 as SEC-27…SEC-32 and
//     described in doc 10 — `basis: 'phase1.0-observed'`;
//   * `added: 'run3'` marks entries registered after the Phase 1.0 triage of
//     run 3 (doc 10 §4 lists run 1–3 raw counts before these entries existed);
//   * entries never change an assertion; they only change how a failing
//     assertion is reported (XFAIL instead of FAIL);
//   * when a later slice fixes a defect, its entry is REMOVED in that slice,
//     turning the test into an ordinary regression test.
//
// A test listed here that passes is reported as XPASS ("declared defect not
// reproduced") and fails the run until the entry is reviewed.
const e = (sec, reason, basis = 'phase0-static', added = 'initial') => Object.freeze({ sec, reason, basis, added });
const late = (sec, reason) => e(sec, reason, 'phase0-static', 'run3');      // documented in 04, omitted from the first list
const observed = (sec, reason) => e(sec, reason, 'phase1.0-observed', 'run3'); // new: first observed by this suite

export const EXPECTED_FAILURES = Object.freeze({
  // ── Authentication / session tenant ────────────────────────────────────
  'AUTH-LOGIN-TENANT-INJECT-01': e('SEC-01', 'legacy /auth/login copies a client-supplied tenantId into the JWT'),
  'AUTH-LOGIN-TENANT-INJECT-02': e('SEC-01', 'an injected tenantId grants read access to the foreign tenant\'s documents'),
  'AUTH-LOGIN-MEMBERSHIP-INJECT-01': e('SEC-01', 'legacy /auth/login copies a client-supplied membershipId into the JWT'),
  'AUTH-REFRESH-PRESERVE-01': e('SEC-12', 'refreshTokens() drops tenantId/membershipId'),
  'AUTH-SWITCH-REFRESH-01': e('SEC-12', 'refresh after switch-tenant falls back to the home-agency tenant'),
  'AUTH-2FA-PRESERVE-01': e('SEC-12', '2FA verify calls finalizeLogin without the selected tenant'),
  'AUTH-REVOKE-REFRESH-01': e('SEC-12', 'refresh is not re-validated against an ACTIVE membership'),
  'AUTH-REVOKE-ACCESS-01': e('SEC-12', 'JwtStrategy does not re-validate the membership per request'),
  'AUTH-JWT-BOOT-01': e('SEC-23', 'no boot assertion: the server starts in production without JWT secrets'),
  'AUTH-JWT-DEFAULT-FORGE-01': e('SEC-23', 'without JWT_SECRET a token signed with the public default secret is accepted'),
  'AUTH-REFRESH-FORGED-01': observed('SEC-27', 'refresh decodes without verifying; the bcrypt comparison only covers the first 72 bytes, which an access token shares'),
  'AUTH-REFRESH-PREFIX-01': observed('SEC-27', 'a token forged from the victim\'s user id alone passes the 72-byte bcrypt comparison and yields the victim\'s session'),

  // ── Documents ───────────────────────────────────────────────────────────
  'DOC-PATCH-CROSS-01': e('SEC-02/SEC-05', 'PATCH /documents/:id does not pass the caller to the tenant gate'),
  'DOC-VERIFY-CROSS-01': e('SEC-05', 'verify does not pass the caller to the tenant gate'),
  'DOC-REJECT-CROSS-01': e('SEC-05', 'reject (verify action) does not pass the caller to the tenant gate'),
  'DOC-RENEW-CROSS-01': e('SEC-05', 'renew does not pass the caller to the tenant gate'),
  'DOC-ARCHIVE-CROSS-01': e('SEC-05', 'archive does not pass the caller to the tenant gate'),
  'DOC-UNARCHIVE-CROSS-01': e('SEC-05', 'unarchive does not pass the caller to the tenant gate'),
  'DOC-META-TENANT-01': e('SEC-02', 'Partial<CreateDocumentDto> body is not validated; tenantId/entity fields are mass-assignable'),
  'DOC-META-STATUS-01': e('SEC-02', 'status / verification fields are mass-assignable through PATCH'),
  'DOC-META-FILEURL-01': e('SEC-02', 'fileUrl is mass-assignable through PATCH'),
  'DOC-META-AUDIT-01': e('SEC-02', 'audit fields (uploadedById, deletedAt) are mass-assignable through PATCH'),
  'DOC-EXPIRING-CROSS-01': e('SEC-07', 'GET /documents/expiring has no tenant predicate'),
  'DOC-EMP-SUBRES-CROSS-01': e('SEC-07', '/employees/:id/documents|compliance|certifications are unscoped'),
  'DOC-UPLOAD-CROSS-01': e('SEC-14', 'assertEntityOwnedByActiveTenant is pilot-only; upload into a foreign entity is accepted'),
  'DOC-PUBLIC-UPLOAD-01': e('SEC-15', 'public upload attaches files to any applicant UUID without an application token'),
  'DOC-CONTRACT-LINK-CROSS-01': e('SEC-18', 'contract documentId is accepted without owner/tenant check'),
  'DOC-STORAGE-TRAVERSAL-01': e('SEC-02 (iii)', 'fetchDocumentBuffer joins the stored path without a storage-root prefix check'),
  'DOC-STORAGE-SSRF-01': e('SEC-02 (iii)', 'fetchDocumentBuffer fetches any http(s) fileUrl'),
  'DOC-STORAGE-TRAVERSAL-02': late('SEC-02 (iii)', 'GET /documents/:id/file resolves the stored path without a storage-root check'),
  'DOC-STORAGE-SSRF-02': late('SEC-02 (iii)', 'GET /documents/:id/file fetches any http(s) fileUrl'),
  'DOC-CONTRACT-LIST-CROSS-01': observed('SEC-31', 'GET /employees/:employeeId/contracts has no tenant check'),

  // ── Employees ───────────────────────────────────────────────────────────
  'EMP-SEARCH-SCOPE-01': e('SEC-04', 'search overwrites where.OR and widens the external-actor scope'),
  'EMP-SEARCH-SCOPE-02': e('SEC-04', 'search overwrites where.OR and widens the partner-agency scope'),
  'EMP-DRIVERS-SCOPE-01': e('SEC-04', 'driversOnly appends to where.OR and widens the scope'),
  'EMP-DRIVERS-SCOPE-02': late('SEC-04', 'driversOnly appends to where.OR and widens the HR Manager scope too'),

  // ── Workflow / pipeline (TW-024 L1–L12) ─────────────────────────────────
  'WF-LIST-CROSS-01': e('SEC-09 L1', 'workflow list is unscoped with the pilot off'),
  'WF-BYID-CROSS-01': e('SEC-09 L2', 'board/candidates/stats by id are unscoped'),
  'WF-STAGE-DETAILS-CROSS-01': e('SEC-09 L3', 'stage details are unscoped'),
  'WF-NOTE-ADD-CROSS-01': e('SEC-09 L5', 'stage notes are added without tenant check'),
  'WF-NOTE-DEL-CROSS-01': e('SEC-09 L5', 'stage notes are deleted without tenant check'),
  'WF-ASSIGN-DEL-CROSS-01': e('SEC-09 L6', 'assignment hard delete without tenant check'),
  'WF-REORDER-CROSS-01': e('SEC-09 L8', 'stage reorder accepts stage ids of another workflow'),
  'WF-ASSIGN-STAMP-01': e('SEC-09 L9', 'new assignments are not tenant-stamped'),
  'WF-CAND-ASSIGN-CROSS-01': late('SEC-09 L4', 'getCandidateAssignments has no tenant gate'),
  'WF-ASSIGN-CROSS-01': observed('SEC-28', 'a tenant-B candidate can be assigned to a tenant-A workflow'),
  'WF-ADVANCE-CROSS-01': observed('SEC-28', 'a tenant-B assignment can be advanced by a tenant-A user'),
  'WF-FLAG-CROSS-01': observed('SEC-28', 'tenant-B stage progress can be flagged by a tenant-A user'),
  'WF-STAGE-UPDATE-CROSS-01': observed('SEC-28', 'tenant-B stage can be renamed by a tenant-A user'),
  'WF-UPDATE-CROSS-01': observed('SEC-28', 'tenant-B workflow can be renamed by a tenant-A user'),

  // ── Notifications ──────────────────────────────────────────────────────
  'NOTIF-FANOUT-CROSS-01': e('SEC-06', 'document notifications go to SA/HRM/CO users in every tenant'),
  'NOTIF-FANOUT-OWNER-01': e('SEC-06', 'recipients are not derived from the document owner\'s tenant'),
  'NOTIF-READ-CROSS-01': observed('SEC-29', 'PATCH /notifications/:id/read does not check the recipient'),
  'NOTIF-PREFS-MASS-01': late('SEC-25', 'updatePreferences passes non-matrix keys (here userId) into the update: the caller\'s row is re-pointed to another user'),

  // ── Attendance ─────────────────────────────────────────────────────────
  'ATT-CREATE-CROSS-01': e('SEC-10', 'attendance create does not thread the caller; no tenant check'),
  'ATT-INVALID-DATE-01': e('SEC-22', 'an overflow date (Feb 30) passes validation and is stored as March'),

  // ── Recycle bin ────────────────────────────────────────────────────────
  'RB-LIST-CROSS-01': e('SEC-07', 'recycle-bin list relies on the inert pilot scope'),
  'RB-RESTORE-CROSS-01': e('SEC-07', 'recycle-bin restore relies on the inert pilot scope'),
  'RB-HARD-LIVE-01': e('SEC-24', 'hard delete does not require deletedAt'),

  // ── Compliance ─────────────────────────────────────────────────────────
  'COMP-ALERTS-CROSS-01': e('SEC-07', 'compliance alerts are unscoped'),
  'COMP-EXPIRING-CROSS-01': e('SEC-07', 'compliance expiring-documents is unscoped'),
  'COMP-EMP-CROSS-01': e('SEC-07', 'compliance employee view is unscoped'),
  'COMP-ALERT-UPDATE-CROSS-01': observed('SEC-32', 'PATCH /compliance/alerts/:id has no tenant check'),

  // ── Audit logs ─────────────────────────────────────────────────────────
  'LOG-LIST-CROSS-01': observed('SEC-30', 'GET /logs returns other tenants\' audit entries to a tenant HR Manager'),

  // ── Reports ────────────────────────────────────────────────────────────
  'REP-PREVIEW-CROSS-01': e('SEC-08', 'legacy report engine has no tenant predicate for document sources'),
});
