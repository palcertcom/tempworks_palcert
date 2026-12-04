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
  'AUTH-LOGIN-TENANT-INJECT-01': x('SEC-01', 'SESSION_TENANT_NOT_INJECTABLE', { status: OK2, details: { sessionTenant: 'T_B' } },
    'auth.controller.ts:43-61; auth.service.ts:221-224,465,476-480; jwt.strategy.ts:127', 'legacy /auth/login copies a client-supplied tenantId into the JWT without a membership check'),
  'AUTH-LOGIN-TENANT-INJECT-02': x('SEC-01', 'ACCESS_DENIED', { status: [200] },
    'as SEC-01; tenant gate trusts the injected claim', 'an injected tenantId grants read access to the foreign tenant\'s document'),
  'AUTH-LOGIN-MEMBERSHIP-INJECT-01': x('SEC-01', 'CLAIM_NOT_INJECTABLE', { status: OK2, details: { claim: 'membershipId' } },
    'auth.service.ts:476-480', 'legacy /auth/login copies a client-supplied membershipId into the JWT'),
  'AUTH-REFRESH-PRESERVE-01': x('SEC-12', 'SESSION_TENANT_PRESERVED', { status: OK2, details: { sessionTenant: 'T_A' } },
    'auth.service.ts:~569 refreshTokens', 'refresh drops tenantId/membershipId; the session falls back to the home tenant'),
  'AUTH-SWITCH-REFRESH-01': x('SEC-12', 'SESSION_TENANT_PRESERVED', { status: OK2, details: { sessionTenant: 'T_A' } },
    'auth.service.ts:~569', 'refresh after switch-tenant falls back to the home tenant'),
  'AUTH-2FA-PRESERVE-01': x('SEC-12', 'SESSION_TENANT_PRESERVED', { status: OK2, details: { sessionTenant: 'T_A' } },
    'auth.service.ts:424 finalizeLogin', '2FA verify finalises the login without the selected tenant'),
  'AUTH-REVOKE-REFRESH-01': x('SEC-12', 'REFRESH_REJECTED_AFTER_REVOCATION', { status: OK2, details: { sessionTenant: 'T_A' } },
    'auth.service.ts refreshTokens (no membership check)', 'refresh is not re-validated against an ACTIVE membership'),
  'AUTH-REVOKE-ACCESS-01': x('SEC-12', 'MEMBERSHIP_REVALIDATED_PER_REQUEST', { status: [200] },
    'jwt.strategy.ts:127', 'JwtStrategy does not re-validate the membership per request'),
  'AUTH-JWT-BOOT-01': x('SEC-23', 'PRODUCTION_REQUIRES_JWT_SECRETS', { details: { started: true } },
    'jwt.strategy.ts:40 (hard-coded fallback, no boot assertion)', 'the server starts in production without JWT secrets'),
  'AUTH-JWT-DEFAULT-FORGE-01': x('SEC-23', 'DEFAULT_SECRET_REJECTED', { status: [200] },
    'jwt.strategy.ts:40', 'without JWT_SECRET a token signed with the public default secret is accepted'),
  'AUTH-REFRESH-FORGED-01': x('SEC-27', 'REFRESH_TOKEN_VERIFIED', { status: OK2, details: { tokenKind: 'access-token' } },
    'auth.controller.ts:115-117; auth.service.ts:554-566 (restricted detail: doc 14)', 'refresh does not verify the token and its stored-hash comparison does not cover the whole token', 'phase1.0-observed'),
  'AUTH-REFRESH-PREFIX-01': x('SEC-27', 'REFRESH_TOKEN_VERIFIED', { status: OK2, details: { tokenKind: 'unsigned', issuedFor: 'victim' } },
    'as AUTH-REFRESH-FORGED-01', 'a token without a valid signature yields another user\'s session', 'phase1.0-observed'),

  // ── Documents ───────────────────────────────────────────────────────────
  'DOC-PATCH-CROSS-01': x('SEC-02/SEC-05', ROW, { status: [200], includes: { changed: ['notes'] } },
    'documents.controller.ts:235-241; documents.service.ts:190-196,990-1052', 'PATCH /documents/:id does not pass the caller to the tenant gate'),
  'DOC-VERIFY-CROSS-01': x('SEC-05', ROW, { status: OK2, includes: { changed: ['status'] } },
    'documents.service.ts:190-196; controller passes only user.id', 'verify does not pass the caller to the tenant gate'),
  'DOC-REJECT-CROSS-01': x('SEC-05', ROW, { status: OK2, includes: { changed: ['status'] } },
    'as DOC-VERIFY-CROSS-01', 'reject (verify action) does not pass the caller to the tenant gate'),
  'DOC-RENEW-CROSS-01': x('SEC-05', ROW, { status: OK2, includes: { changed: ['archivedAt'] } },
    'documents.service.ts:1292-1400 renew', 'renew does not pass the caller to the tenant gate (the original is archived)'),
  'DOC-ARCHIVE-CROSS-01': x('SEC-05', ROW, { status: OK2, details: { changed: ['archivedAt'] } },
    'documents.service.ts:1405-1420 archive', 'archive does not pass the caller to the tenant gate'),
  'DOC-UNARCHIVE-CROSS-01': x('SEC-05', ROW, { status: OK2, details: { changed: ['archivedAt'] } },
    'documents.service.ts unarchive', 'unarchive does not pass the caller to the tenant gate'),
  'DOC-META-TENANT-01': x('SEC-02', 'FIELD_NOT_WRITABLE', { status: [200], details: { changed: ['tenantId', 'entityId', 'entityType'] } },
    'documents.service.ts:1010 (body spread into update)', 'Partial<CreateDocumentDto> body is not validated; tenant/owner fields are mass-assignable'),
  'DOC-META-STATUS-01': x('SEC-02', 'FIELD_NOT_WRITABLE', { status: [200], details: { changed: ['status', 'verifiedById'] } },
    'documents.service.ts:1010', 'status / verification fields are mass-assignable through PATCH'),
  'DOC-META-FILEURL-01': x('SEC-02', 'FIELD_NOT_WRITABLE', { status: [200], details: { changed: ['fileUrl'] } },
    'documents.service.ts:1010', 'fileUrl is mass-assignable through PATCH'),
  'DOC-META-AUDIT-01': x('SEC-02', 'FIELD_NOT_WRITABLE', { status: [200], details: { changed: ['uploadedById', 'deletedAt'] } },
    'documents.service.ts:1010', 'audit fields (uploadedById, deletedAt) are mass-assignable through PATCH'),
  'DOC-EXPIRING-CROSS-01': x('SEC-07', LEAK, { status: [200], details: { leaked: ['D_B_EXP'] } },
    'documents.service.ts:1516-1525', 'GET /documents/expiring has no tenant predicate'),
  'DOC-EMP-SUBRES-CROSS-01': x('SEC-07', LEAK, { includes: { leaked: ['documents', 'compliance'] } },
    'employees.service.ts:666-725', '/employees/:id/documents and /compliance are unscoped'),
  'DOC-UPLOAD-CROSS-01': x('SEC-14', WRITE, { status: [201], details: { created: 1 } },
    'documents.service.ts:228-275 (assertEntityOwnedByActiveTenant pilot-only)', 'upload into a foreign entity is accepted'),
  'DOC-PUBLIC-UPLOAD-01': x('SEC-15', 'PUBLIC_UPLOAD_REQUIRES_APPLICATION_TOKEN', { status: [201], details: { created: 1 } },
    'documents.controller.ts:134-160; documents.service.ts:651-801', 'public upload attaches files to any applicant UUID'),
  'DOC-CONTRACT-LINK-CROSS-01': x('SEC-18', 'NO_FOREIGN_REFERENCE', { status: [201], details: { created: 1 } },
    'contracts/dto/contract.dto.ts:25-28; contracts.service.ts:110', 'contract documentId is accepted without owner/tenant check'),
  'DOC-STORAGE-TRAVERSAL-01': x('SEC-02 (iii)', 'STORAGE_ROOT_ENFORCED', { status: [200, 201] },
    'documents.service.ts:92-107 fetchDocumentBuffer', 'bulk download joins the stored path without a storage-root check'),
  'DOC-STORAGE-TRAVERSAL-02': x('SEC-02 (iii)', 'STORAGE_ROOT_ENFORCED', { status: [200] },
    'documents.service.ts:553-575', 'GET /documents/:id/file resolves the stored path without a storage-root check'),
  'DOC-STORAGE-SSRF-01': x('SEC-02 (iii)', 'NO_OUTBOUND_FETCH', { status: [200, 201], details: { canaryHits: 1 } },
    'documents.service.ts:92-107', 'bulk download fetches any http(s) fileUrl'),
  'DOC-STORAGE-SSRF-02': x('SEC-02 (iii)', 'NO_OUTBOUND_FETCH', { status: [200], details: { canaryHits: 1 } },
    'documents.service.ts:553-575', 'GET /documents/:id/file fetches any http(s) fileUrl'),
  'DOC-CONTRACT-LIST-CROSS-01': x('SEC-31', LEAK, { status: [200], details: { leaked: ['C_B1'] } },
    'contracts.controller.ts:21,25-27; contracts.service.ts:82', 'GET /employees/:employeeId/contracts has no tenant check', 'phase1.0-observed'),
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
  'RB-LIST-CROSS-01': x('SEC-07', LEAK, { status: [200], details: { leaked: ['D_B_DELETED'] } }, 'recycle-bin.service.ts:165-168', 'recycle-bin list relies on the inert pilot scope'),
  'RB-RESTORE-CROSS-01': x('SEC-07', ROW, { status: [201], details: { changed: ['deletedAt'] } }, 'restore.service.ts:37-45', 'recycle-bin restore relies on the inert pilot scope'),
  'RB-HARD-LIVE-01': x('SEC-24', 'ONLY_SOFT_DELETED_HARD_DELETABLE', { status: [200] }, 'recycle-bin/hard-delete.service.ts:20-25', 'hard delete does not require deletedAt'),

  // ── Compliance ─────────────────────────────────────────────────────────
  'COMP-ALERTS-CROSS-01': x('SEC-07', LEAK, { status: [200], details: { leaked: ['CA_B1'] } }, 'compliance.service.ts:56-260', 'compliance alerts are unscoped'),
  'COMP-EXPIRING-CROSS-01': x('SEC-07', LEAK, { status: [200], details: { leaked: ['D_B_EXP'] } }, 'compliance.service.ts', 'compliance expiring-documents is unscoped'),
  'COMP-EMP-CROSS-01': x('SEC-07', LEAK, { status: [200], details: { leaked: ['D_B1'] } }, 'compliance.service.ts', 'compliance employee view is unscoped'),
  'COMP-ALERT-UPDATE-CROSS-01': x('SEC-32', ROW, { status: [200], details: { changed: ['status'] } }, 'compliance.controller.ts:69-71; compliance.service.ts:128', 'PATCH /compliance/alerts/:id has no tenant check', 'phase1.0-observed'),

  // ── Audit logs ─────────────────────────────────────────────────────────
  'LOG-LIST-CROSS-01': x('SEC-30', LEAK, { status: [200], details: { leaked: ['AL_B1'] } }, 'logs.controller.ts:18-20; logs.service.ts:115', 'GET /logs returns other tenants\' audit entries to a tenant HR Manager', 'phase1.0-observed'),

  // ── Reports ────────────────────────────────────────────────────────────
  'REP-PREVIEW-CROSS-01': x('SEC-08', LEAK, { status: [201], details: { leaked: ['D_B1'] } }, 'reports.service.ts:43-57,175-480', 'legacy report engine has no tenant predicate for document sources'),
  'REP-RUN-CROSS-DATA-01': x('SEC-08', LEAK, { status: [200, 201], details: { leaked: ['D_B1'] } }, 'reports.service.ts run → executeReport', 'saved-report execution uses the same unscoped engine', 'phase0-static'),
});
