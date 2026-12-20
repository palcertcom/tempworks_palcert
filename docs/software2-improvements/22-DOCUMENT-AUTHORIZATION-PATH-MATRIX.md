# 22 — Document Authorization Path Matrix (Phase 1.1-B)

| Field | Value |
|---|---|
| Phase | 1.1-B, Package B (document security) |
| Branch | `claude/tempworks-software2-improvements` (draft PR #1) |
| Policy | `backend/src/documents/document-access.policy.ts` (`DocumentAccessPolicy`) |
| Implementation notes | `20-PHASE1-1-B-DOCUMENT-SECURITY-IMPLEMENTATION.md` |
| Test results | `21-PHASE1-1-B-TEST-RESULTS.md` |
| Status | Implemented on the branch and verified on the synthetic local fixture only. **Not deployed.** |

This matrix lists every HTTP path that reads, writes, or exposes a `Document` row or its file, either directly or through a related entity (employee, applicant, contract, compliance alert, recycle bin). For each path it gives the following:

- the guard (roles or permission) that runs **before** the service;
- the policy decision the service applies;
- the lifecycle rule;
- the regression tests that prove it.

## 1. Policy rule (applies to every row below)

Let **effective tenant** be the tenant of the document's **owner**. The owner is the employee, applicant or agency row; for a `USER` owner it is the user's agency; for `ATTENDANCE` it is the attendance record, falling back to its employee. When the owner exists but has no tenant, the effective tenant is the document's `tenantId` column.

| Caller | By-id read / mutation | List / search / KPI / expiring |
|---|---|---|
| Tenant user (selected tenant **T**) | Allowed only if the owner exists **and** the effective tenant = T | Rows with `tenantId = T`, minus rows whose owner is missing or belongs to another tenant |
| Legacy unscoped session (no tenant selected, BD-45) | Allowed only if the effective tenant is NULL | NULL-tenant pool only |
| Platform administrator (`PlatformAdmin` row) | Allowed (any tenant; owner may be missing) | Selected tenant (see §3 for the `?tenantId=` override) |
| Internal principal (scheduler) | Allowed; explicit `internalDocumentPrincipal(purpose)` | Unrestricted |
| **No caller** | **Never allowed.** `documentPrincipal()` raises 401 `AUTH.PRINCIPAL_REQUIRED`; every service method requires a caller argument | — |

Further rules:

- **Denials.** A denial on a by-id path is always **404 `DOCUMENT.NOT_FOUND`**, so a foreign document's existence is not disclosed.
- **Lifecycle.**
  - Live actions (read, download, update, verify, renew, archive, unarchive, delete, link) require `deletedAt IS NULL`.
  - `restore` and `hard-delete` require a soft-deleted row. On a live row they return 409 `DOCUMENT.NOT_DELETED`, and only **after** the tenant decision has passed.
- **Read permission.** A caller without general document read access (built-in reader role, the `documents:read` role permission, or an agency override) reaches `ATTENDANCE` documents only.
- **Grants.** Grants (`EmployeeAgencyAccess`) do **not** widen document access. BD-10 was approved on 2026-12-04 (product owner): employee sharing does not imply document sharing (`31` §4).
- **Mutations.** Every mutation runs in one transaction with these steps:
  1. lock the document `FOR UPDATE` and the owner `FOR SHARE`;
  2. re-decide on the locked state;
  3. apply a conditional `updateMany` or `deleteMany`.

  This closes the time-of-check/time-of-use (TOCTOU) window between check and write.

## 2. Path matrix

Legend:
- **Guard**: `@Roles` OR `@RequirePermission`. These are OR-combined; that is SEC-17, unchanged.
- **Action**: the `DocumentAction` passed to the policy.
- **Tests**: test IDs in `backend/test/security/tests/` (`02-documents`, `06-modules`, `03-employees`, `12-document-policy`).

### 2.1 `DocumentsController` (`/documents`)

| # | Method and path | Guard | Service | Policy decision | Lifecycle | Tests |
|---|---|---|---|---|---|---|
| 1 | `GET /documents` (list, search, filters) | SA, HRM, CO, Recruiter, Finance, Read Only | `findAll(filter, caller)` | `listScope(caller)`, plus the BD-01 `?tenantId=` override (§3) | Live (`deletedAt` null) unless `archived` is filtered | DOC-LIST-SAME-01, DOC-LIST-CROSS-01, DOC-SEARCH-CROSS-01, DOCP-ORPHAN-01, DOCP-MISMATCH-MUT-01, DOCP-LIST-SCOPE-01, BD09-* |
| 2 | `GET /documents/kpis` | as 1 | `getKpis(filter, caller)` | as 1 | Live | DOC-KPI-CROSS-01 |
| 3 | `GET /documents/expiring?days=` | SA, HRM, CO, Recruiter, Read Only | `getExpiringDocuments(days, caller)` | `listScope`; `days` clamped to 1..3650 | Live, not archived | DOC-EXPIRING-SAME-01, DOC-EXPIRING-CROSS-01 |
| 4 | `GET /documents/entity/:type/:id` | as 1 | `findByEntity(type, id, page, caller)` | Owner gate (`assertCanAttach`); an empty page when denied; a column predicate for legacy NULL-tenant owners | Live; `archived` flag | DOC-BYENTITY-CROSS-01, DOCP-CANDIDATE-01, DOCP-ARCHIVED-01 |
| 5 | `GET /documents/:id` | as 1 | `findOne(id, caller)` | `authorize('read')` | Live | DOC-DETAIL-SAME-01, DOC-DETAIL-CROSS-01, DOCP-PLATFORM-01, DOCP-ORPHAN-01, DOCP-DELETED-LIVE-OPS-01, DOCP-ARCHIVED-01, DOCP-PERM-AGENCY-01 |
| 6 | `GET /documents/:id/file` (preview and download proxy) | as 1 | `readDocumentBytes(id, caller)` then `StorageService.readStoredFile` | `authorize('download')`; storage safety (§4) | Live | DOC-FILE-SAME-01, DOC-FILE-CROSS-01, DOC-STORAGE-TRAVERSAL-02, DOC-STORAGE-SSRF-02, DOCP-STORAGE-SYMLINK-01, DOCP-PLATFORM-01 |
| 7 | `POST /documents/bulk-download` | as 1 | `createBulkDownloadArchive(ids, caller)` | Validated `BulkDownloadDto` (1–500 UUIDs); `authorize('download')` per id; denied ids are skipped silently | Live | DOC-BULK-SAME-01, DOC-BULK-CROSS-01, DOC-STORAGE-TRAVERSAL-01, DOC-STORAGE-SSRF-01, DOCP-ALLOWLIST-BULK-01, DOCP-MISMATCH-MUT-01 |
| 8 | `POST /documents/upload` | SA, HRM, CO, Recruiter | `create(dto, file, caller)` | `assertCanAttach` **before** storage, then again inside the transaction (owner `FOR SHARE`); `tenantId` is taken **from the owner** with no caller fallback | — | DOC-UPLOAD-SAME-01, DOC-UPLOAD-CROSS-01, DOCP-CANDIDATE-UPLOAD-01 |
| 9 | `POST /documents/public/upload` (`@Public`) | none | `publicCreate` | **Phase 1.1-C:** the `uploadToken` issued by `POST /applicants/public/submit` for this applicant is verified before any DB or storage work (403 `DOCUMENT.PUBLIC_UPLOAD_NOT_AUTHORIZED`); live applicant; tenant stamped from the applicant; per-applicant cap | Live applicant | DOC-PUBLIC-UPLOAD-01, DOCC-PUBLIC-UPLOAD-01, DOCC-PUBLIC-UPLOAD-OK-01, DOCC-PUBLIC-PHOTO-01 |
| 10 | `PATCH /documents/:id` | SA, HRM, CO or `documents:update` | `update(id, UpdateDocumentMetadataDto, caller)` | `rejectProtectedDocumentFields` (400 `DOCUMENT.FIELD_NOT_EDITABLE`), the pipe, then `withLockedDocument('update')`; `documentTypeId` must exist and not be deleted | Live | DOC-PATCH-SAME-01, DOC-PATCH-CROSS-01, DOC-META-*-01, DOCP-ALLOWLIST-*, DOCP-PERM-READONLY-01, DOCP-PERM-RECRUITER-01, DOCP-PLATFORM-01, DOCP-ORPHAN-01, DOCP-MISMATCH-MUT-01, DOCP-DELETED-LIVE-OPS-01 |
| 11 | `POST /documents/:id/verify` (approve or reject) | SA, HRM, CO or `documents:update` | `verify(id, dto, caller)` | `withLockedDocument('verify')`; conditional on `status = PENDING`, otherwise 409 `DOCUMENT.STATE_CHANGED`; alerts resolved in the same transaction | Live | DOC-VERIFY-SAME-01, DOC-VERIFY-CROSS-01, DOC-REJECT-CROSS-01, DOCP-PERM-*, DOCP-DELETED-LIVE-OPS-01 |
| 12 | `POST /documents/:id/renew` | SA, HRM, CO, Recruiter | `renew(id, dto, file, caller)` | `authorize('renew')` before the file is stored; `withLockedDocument('renew')` creates the renewal and archives the original conditionally; renewal tenant = owner tenant | Live | DOC-RENEW-SAME-01, DOC-RENEW-CROSS-01, DOCP-DELETED-LIVE-OPS-01 |
| 13 | `POST /documents/:id/archive` | SA, HRM, CO or `documents:update` | `archive(id, caller)` | `withLockedDocument('archive')`, conditional update | Live | DOC-ARCHIVE-SAME-01, DOC-ARCHIVE-CROSS-01, DOCP-PERM-*, DOCP-MISMATCH-MUT-01 |
| 14 | `POST /documents/:id/unarchive` | as 13 | `unarchive(id, caller)` | `withLockedDocument('unarchive')` | Live | DOC-ARCHIVE-SAME-01, DOC-UNARCHIVE-CROSS-01, DOCP-ARCHIVED-01 |
| 15 | `DELETE /documents/:id` (soft delete) | SA or `documents:delete` | `remove(id, caller)` | `withLockedDocument('delete')` | Live → deleted | DOC-DELETE-SAME-01, BD01-DOC-DELETE-CROSS (decision probe), DOCP-PERM-READONLY-01 |
| 16 | `GET /documents/type-permissions/:typeId` | SA, HRM | unchanged | Global configuration (no document rows) | — | — |
| 17 | `POST /documents/type-permissions/:typeId/:roleId` | SA, HRM | unchanged | Body is now `DocTypePermissionDto` (booleans only). The matrix is still not enforced (SEC-26 (d), unchanged) | — | DOCP-ALLOWLIST-BULK-01 |

### 2.2 Related-entity paths

| # | Method and path | Guard | Service | Policy decision | Tests |
|---|---|---|---|---|---|
| 18 | `GET /employees/:id/documents` | employees read | `EmployeesService.getDocuments(id, archived, actor, caller)` | `findOne(id, actor)` (existing employee visibility, unchanged) **and** the document owner gate; legacy column predicate | DOC-EMP-SUBRES-CROSS-01 |
| 19 | `GET /employees/:id/compliance` | employees read | `getCompliance(id, actor, caller)` | as 18 | DOC-EMP-SUBRES-CROSS-01 |
| 20 | `GET /employees/:id/certifications` | employees read | `getCertifications(id, actor, caller)` | as 18 | DOC-EMP-SUBRES-CROSS-01 |
| 21 | `GET /employees/:employeeId/contracts` | contracts read | `ContractsService.list(id, caller)` | `assertEmployeeAccess`: the employee must exist and be live, then `assertCanAttach(EMPLOYEE)`; 404 otherwise | DOC-CONTRACT-LIST-CROSS-01 |
| 22 | `POST /employees/:employeeId/contracts` | `employees:update` | `create(..., caller)` | `assertEmployeeAccess`, then `assertLinkableDocument`: `authorize('link')`, and the document must belong to **the same employee** (400 `CONTRACT.DOCUMENT_NOT_LINKABLE`) | DOC-CONTRACT-SAME-01, DOC-CONTRACT-LINK-CROSS-01, DOCP-CONTRACT-OTHER-EMP-01, DOCP-CONTRACT-CROSS-EMP-01 |
| 23 | `PATCH /employees/:employeeId/contracts/:contractId` | `employees:update` | `update(..., caller)` | as 22 for a new `documentId` | DOCP-CONTRACT-UPDATE-CROSS-01, DOCP-CONTRACT-CROSS-EMP-01 |
| 24 | `DELETE /employees/:employeeId/contracts/:contractId` | `employees:update` | `remove(..., caller)` | `assertEmployeeAccess` | DOCP-CONTRACT-CROSS-EMP-01 |
| 25 | `POST …/contracts/with-document`, `PATCH …/:contractId/with-document` | `employees:update` | `createWithDocument` / `updateWithDocument` then `DocumentsService.create(…, caller)` | `assertEmployeeAccess`, then upload rules (row 8) | (via rows 8 and 22) |
| 26 | `GET /compliance/dashboard` | readers | `getDashboard(caller)` | Document counts use `listScope`; alert counts use `alertScope` (the alert's document is in scope, or an alert without a document belongs to the selected tenant) | DOCP-COMP-DASHBOARD-01 |
| 27 | `GET /compliance/alerts` | readers | `getAlerts(p, status, severity, caller)` | `alertScope` | COMP-ALERTS-SAME-01, COMP-ALERTS-CROSS-01 |
| 28 | `PATCH /compliance/alerts/:id` | compliance update | `updateAlert(id, dto, caller)` | Existence checked **within** `alertScope` (404 `COMPLIANCE.ALERT_NOT_FOUND`); explicit field list | COMP-ALERT-UPDATE-CROSS-01, DOCP-COMP-ALERT-SAME-01 |
| 29 | `GET /compliance/expiring-documents` | readers | `getExpiringDocuments(days, caller)` | `listScope` | COMP-EXPIRING-CROSS-01 |
| 30 | `GET /compliance/employees/:id` | readers | `getEmployeeCompliance(id, caller)` | Owner gate plus column predicate | COMP-EMP-CROSS-01, DOCP-COMP-DASHBOARD-01 |
| 31 | `GET /compliance/generate-alerts` (mutating GET, unchanged verb) | compliance roles | `generateAlerts(caller)` | Scoped to `listScope`; alert `tenantId` stamped **from the document** | (static; see `20` §6) |
| 32 | Compliance scheduler (cron) | internal | `generateAlerts(internalDocumentPrincipal('compliance-scheduler'))` | Explicit internal principal (never an omitted caller) | (harness `compliance-audit-and-scheduler`) |
| 33 | `GET /recycle-bin?entityType=DOCUMENT` | SA, HRM, CO | `findAll(filter, caller)` | `listScope` (deleted rows) | RB-LIST-SAME-01, RB-LIST-CROSS-01 |
| 34 | `GET /recycle-bin/counts` | SA, HRM, CO | `getEntityCounts(caller)` | DOCUMENT count uses `listScope` | (static) |
| 35 | `GET /recycle-bin/DOCUMENT/:id/related` | SA, HRM, CO | `getRelatedDeletedData(…, caller)` | `listScope` | RB-RELATED-CROSS-01, DOCP-RB-PREVIEW-01 |
| 36 | `GET /recycle-bin/DOCUMENT/:id/preview-hard-delete` | SA, HRM, CO | `previewHardDelete(…, caller)` | `authorize('hard-delete')` | RB-RELATED-CROSS-01, DOCP-RB-PREVIEW-01 |
| 37 | `POST /recycle-bin/DOCUMENT/:id/restore` | SA, HRM, CO | `RestoreService.restore(type, id, caller, …)` | `withLockedDocument('restore')`, conditional on `deletedAt IS NOT NULL`. For APPLICANT or EMPLOYEE with related documents, the owner must pass `assertCanAttach` | RB-RESTORE-SAME-01, RB-RESTORE-CROSS-01, DOCP-RB-RESTORE-LIVE-01 |
| 38 | `DELETE /recycle-bin/DOCUMENT/:id` (permanent) | SA | `HardDeleteService.execute(type, id, caller, reason)` | `withLockedDocument('hard-delete')`; `deleteMany` with `deletedAt IS NOT NULL`. APPLICANT or EMPLOYEE cascades require `assertCanAttach` | RB-HARD-SAME-01, RB-HARD-LIVE-01, BD01-RB-HARD-CROSS (probe), DOCP-PLATFORM-RB-01 |

### 2.3 Paths **not** changed by Phase 1.1-B (remain OPEN or out of scope)

| Path | Why it is not covered | Finding |
|---|---|---|
| Historical Spaces objects (`public-read`) | Phase 1.1-C serves confidential files only through authorised routes and writes new ones private, but objects uploaded before stay `public-read` until the operator conversion (`24` §5) | **SEC-16 OPEN: release blocker** |
| Personal images (photos, avatars) on the static route | BD-46 — **Phase 1.2:** approved and implemented. Personal images are private and served only by the authenticated image routes (`32`) | SEC-16 (part): code closed; historical objects open |
| Document notifications (upload, verify, reject, renew, expiry) | Recipient fan-out across tenants | SEC-06 OPEN (notifications package) |
| Reports engine document sources | Out of scope ("reports security" is excluded by the authorisation) | SEC-08 OPEN |
| Non-document recycle-bin types (employees, applicants, …) | Not document paths | SEC-07 (non-document part) OPEN |
| Attendance document upload routes | Use row 8 (`assertCanAttach` with ATTENDANCE owner); attendance security itself is excluded | SEC-10 OPEN |
| `PATCH /employees/:id` `deletedAt` mass-assignment | Not a document path | SEC-21 (`EMP-MASS-DELETEDAT-01`) OPEN |

## 3. BD-01 boundary (kept, documented)

- **By-id paths** (rows 5–15, 36–38) treat **only** a `PlatformAdmin` row as platform authority. A tenant user whose role is named "System Admin" is a tenant user there. As a result, the decision probes `BD01-DOC-DELETE-CROSS` and `BD01-RB-HARD-CROSS` now report **denied**.
- **List override**: `GET /documents?tenantId=` still uses the pre-existing `isPlatformAuthority()` (super-user tenant filter), which still honours the "System Admin" role name.
- BD-01 is **not resolved**. The product owner must decide whether the role name may keep that list override (`08`).
- **Phase 1.2:** BD-01 was approved on 2026-12-04 (product owner) and implemented. The list override, like every other path, now honours only a `PlatformAdmin` row whose level covers the request; the role name never counts (§6).

## 4. File access rules (rows 6 and 7)

`StorageService.readStoredFile(ref, {maxBytes, timeoutMs})` is the only reader. It applies these rules:

- **Scheme.** Any scheme other than `http(s)` is refused.
- **Remote references** must start with an **approved base**: `DO_SPACES_PUBLIC_URL`, plus the optional operator-supplied `STORAGE_LEGACY_PUBLIC_URLS`.
  - They are read **by key** through the S3 client (`GetObject`), never by fetching the URL. That rules out SSRF and redirects.
  - The read has an abort timeout and a size cap.
  - Remote references are refused when the driver is not S3.
- **Local references.**
  - The key is normalised: NUL, backslash, `.` and `..` segments are rejected.
  - The real path (after `realpath`) must stay inside an approved root (`./uploads`, `UPLOAD_DEST`).
  - The file is opened with `O_NOFOLLOW`, must be a regular file, and must be within the size cap.
- **Failure.** Any failure becomes 404 `DOCUMENT.FILE_UNAVAILABLE`; the cause is not echoed.
- **Defaults.** `DOCUMENT_READ_MAX_BYTES` is 50 MiB and `DOCUMENT_READ_TIMEOUT_MS` is 20 s.

## 5. Phase 1.1-C additions (`23`)

### 5.1 Capability per action (REV-027)

Every row above now also requires the action capability of `23` §3 (tenant **and** capability). `attendance:read` alone reaches only rows 5–6 for ATTENDANCE documents. A capability denial on a readable document is `403 DOCUMENT.ACTION_NOT_PERMITTED`. Row 36 (preview) uses the `restore` capability; row 38 (permanent delete) the `hard-delete` capability.

### 5.2 New and changed paths

| # | Method and path | Guard | Decision | Tests |
|---|---|---|---|---|
| 6 | `GET /documents/:id/file` | as before, plus `attendance:read` | `withSharedDocument('download')`; private response headers (`no-store`, nosniff, sandbox CSP); inline only for PDF / raster images; `?download=1` | DOCC-FILE-*, DOCC-CAP-ATTENDANCE-01, DOCC-OWNER-* |
| 7 | `POST /documents/bulk-download` | as before | plus limits (`23` §7), cancellation, private headers | DOCC-BULK-LIMITS-01 |
| 21 | `GET /employees/:employeeId/contracts` | as before | link revalidated per contract (`documentLinkStatus`); no storage locator | DOCC-CONTRACT-LINKS-01 |
| 22–24 | contract create / update / delete | as before | transactional (`23` §8) | DOC-CONTRACT-*, DOCP-CONTRACT-* |
| 39 | `GET /finance/:id/attachments/:attachmentId/file` | finance read roles + `finance:read` | finance record in caller scope, attachment belongs to it | DOCC-ATT-* |
| 40 | `GET /vehicles/:vehicleId/documents/:docId/file` | vehicle read roles + `vehicles:read` | vehicle in caller scope, document belongs to it | DOCC-ATT-*, DOCC-ATT-PATH-01 |
| 41 | `GET /employees/:employeeId/work-history/:entryId/attachments/:attachmentId/file` | employee read roles + `employees:read` | owning employee passes `assertCanAttach`; entry and attachment belong to it | DOCC-ATT-*, DOCC-ATT-PATH-01 |
| 42 | `GET /profile-notes/attachments/:attachmentId/file` | authenticated | note owner passes `assertCanAttach` | DOCC-ATT-* |
| 43 | Static `/uploads/*` | none | allow-list: public assets and personal images only; everything else 404 | DOCC-STATIC-*, DOC-STORAGE-STATIC-UNAUTH-01 |

All attachment routes answer one generic `404 FILE.NOT_FOUND`.

### 5.3 BD-01 boundary (REV-028)

Unchanged by default (§3). `DOCUMENT_LIST_OVERRIDE_AUTHORITY=platform-admin` aligns the list override with the by-id paths. Observed matrix: `25` §7.

**Phase 1.2:** superseded. The switch was removed, and list and by-id paths use the same `PlatformAdmin`-only authority (BD-01, `31` §1). REV-028 is closed in code.

## 6. Phase 1.2 changes (`31`, `32`, `27`)

| Subject | Change | Evidence (`30`) |
|---|---|---|
| Platform authority on every document path (lists, KPIs, by-id, files, bulk, recycle bin) | Only a `PlatformAdmin` row whose level covers the request (BD-01); `DOCUMENT_LIST_OVERRIDE_AUTHORITY` removed | `BD01-DOC-DELETE-CROSS-01`, `BD01-RB-HARD-CROSS-01`, `14` |
| Tenant selection | A non-platform selection narrows only; a foreign selection is 403 (BD-05) | `BD05-*` |
| Employee sharing | Never extends to documents, contract document references, attendance attachments or bulk exports (BD-10) | `15` `BD10-*` |
| Responses | No `fileUrl` / `photoUrl` / `avatarUrl` and no confidential storage URL in any JSON response, nested relations and audit payloads included; `hasFile` / `hasPhoto` / `hasAvatar` instead (BD-47) | `15` `BD47-NO-LOCATORS-01`, `17` `WF-NO-LOCATORS-01` |
| Personal images | Private; authenticated image routes with placeholders (BD-46) | `15` `BD46-*` |
| Public application upload | Capability + lifecycle, atomic limits, content check, cleanup of the object just created (REV-034) | `16` |
| Bulk ZIP | Authorisation and locator re-decided before each read (REV-036) | `02`, `13`, component self-test |
| Profile-note attachments | Same rule as the parent note: scope, `:read` / `:update` of the owner module, live note (REV-035) | `18`, `29` §4 |


## 7. Phase 1.3 changes (`33`, `34`)

| Path | Change | Tests |
|---|---|---|
| `GET /documents` (list, KPIs) with `tenantScope=all` | Aggregation over the server-derived authorized tenant set; per-tenant permission; selection narrows only (REV-038) | `AGG-ALL-DOCUMENTS-01`, `AGG-SELECT-NARROW-01`, `AGG-REVOKED-01`, `AGG-PAGINATION-01` |
| `POST /documents/bulk-download` and other POST reads by platform principals | SUPPORT level is enough; mutations need OPERATOR; permanent deletion SUPER (REV-039) | `PA-ACTION-POST-READ-01`, `PA-ACTION-BULK-DELETE-01` |
| Every document response shape | Locators removed from nested data, arrays, free text, audit records, error payloads, exports; unknown hosts treated as confidential; logo fields validated (REV-040) | `REV040-*`, component self-test |
| Document notifications (upload, verify, reject, expiry, renew) | Recipients from the document owner's tenant (SEC-06) | `NOTIF-FANOUT-*`, `NOTIF-ATTRIBUTION-01` |
| Reports over documents (preview, run, export, joins) | Engine-level tenant predicate (SEC-08) | `REP-*` |

## Phase 7A update (`71` §2, `70`, `77`)

| Path or rule | Change | Approval | Tests |
|---|---|---|---|
| Document access policy (`documents/document-access.policy.ts`) | Uses `requirementSatisfied`: a role-gated action needs the listed role **and** the permission. The `System Admin` name no longer satisfies `documents:*` by itself | BD-07 | `P7A-BD07-*`, `DOCC-CAP-EMPREADER-01` |
| Revert verification | Permission-only (`documents:revert-verification`), in line with BD-24 | BD-07 / BD-24 | `FN-REVERT-*`, `P3-REVERT-*` |
| Dashboard document figures | Same rule as the list | BD-07 | `P3-DASH-*` |
| Tenantless callers | 403 `TENANT.ASSOCIATION_REQUIRED` before any document path | BD-45 | `P7A-BD45-TENANTLESS-01` |
| Document digest and expiry notifications | Recipients are current members holding `documents:read` in the document's company. An expiry reminder is revalidated at delivery against the current interval configuration (REV-076) | BD-08, P7A | `P7A-BD08-SEND-ALL-01`, `P7A-REV076-CONFIG-CHANGED-01` |
| Contract termination document | The CHECK-constraint rejection is returned as 409 `CONTRACT.TERMINATION_DOCUMENT_CONFLICT`, not 500 | P7A (NC-07) | `P7A-NC07-DB-CHECK-01`, `P4-TERM-*` |
| Restore of document files (DR) | Restored objects get the ACL of their storage class (confidential documents private), verified after each write. The restore never writes `public-read` by itself | P7A (RR-01) | drill C3, C6, C8 (`70`) |

The rest of this matrix is unchanged.

## Phase 7A-RBAC changes (`81`)

| Path | Change |
|---|---|
| All document surfaces for Finance | Finance holds no `documents:*` / `compliance:read` (R-09). The only document rule Finance can satisfy is the attendance-proof read (`attendance:read`, ATTENDANCE-linked documents only). |
| Reports joining documents / compliance / agencies | The joined module's permission is required in addition to `reports:*` (R-09 indirect path). |
| `restore` of a deleted document | System Admin + `recycle-bin:restore` + the original record's permission (R-05). |
| `preview-deleted` (hard-delete preview) | New action: System Admin / HR / Compliance with `recycle-bin:read` (listing and preview unchanged by R-05). |
| Non-read actions on ATTENDANCE-linked documents | Require the attendance write capability (R-07: Recruiter reads only). |
| `POST /documents/bulk-download` | Declared `documents:read` (was `documents:create`); each document still authorized individually. |
