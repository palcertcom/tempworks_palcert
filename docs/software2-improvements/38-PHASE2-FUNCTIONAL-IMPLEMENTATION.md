# 38 — Phase 2 Functional Implementation (TW-001, 002, 003, 004, 007, 009, 010, 011, 012, 014)

| Field | Value |
|---|---|
| Authorization | Phase 2 "Authorized Functional Development", product-owner decision of 2026-12-04 (GO FOR DEVELOPMENT) |
| Branch / PR | `claude/tempworks-software2-improvements`, PR #1 (draft, not merged) |
| Approved decisions | BD-15, 16, 17, 18, 19, 22, 24, 25, 26, 27, 29 — verbatim in `41`. Binding earlier decisions: BD-01, 03, 05, 10, 11, 43, 46, 47 |
| Constraints kept | No Prisma schema change, no migration, no package manifest or lockfile change, six locales, private storage, tenant isolation, no deployment, no production access |
| Related | `39` (test results), `40` (Package E maintenance), `41` (decisions), `02` / `37` (traceability) |

Status values follow the authorization: **VERIFIED** only when every approved acceptance criterion has been demonstrated; **IMPLEMENTED** when the behaviour is in the code and tested but at least one approved criterion is not yet demonstrated (listed under "Pending").

## 1. Summary

| TW | Title | Status | Package / commits | BDs |
|---|---|---|---|---|
| TW-001 | Document search | **VERIFIED** | A — `1bf618e`, `aa02f35` | BD-15, BD-16 |
| TW-014 | Full-name search | **VERIFIED** | A — `1bf618e`, `aa02f35` | BD-16, BD-29 |
| TW-010 | Default employee filters | **VERIFIED** | B — `5e5249b`, `c3447d5` | BD-25 |
| TW-011 | Employee status filter | **VERIFIED** | B — `5e5249b`, `c3447d5` | BD-26 |
| TW-012 | Emergency contact | **VERIFIED** | B — `5e5249b`, `c3447d5` | BD-27 |
| TW-007 | Expired document counter | **IMPLEMENTED** (one criterion BLOCKED, §6) | C — `9c72c5a`, `7a2c23b` | BD-22 |
| TW-009 | Owner after verification + controlled reversal | **VERIFIED** | C — `9c72c5a`, `7a2c23b`; gate `851e731`, `5f2e8ca`, final concurrency test (`39` §2) | BD-24 |
| TW-002 | Candidate entity filter | **VERIFIED** | D — `c1d2dc0`, `eabde94` | BD-17 |
| TW-003 | Document navigation context | **IMPLEMENTED** | D — `c1d2dc0`, `eabde94`; `386f3b3` | BD-18 |
| TW-004 | Preview during metadata editing | **IMPLEMENTED** | D — `c1d2dc0`, `eabde94` | BD-19 |

Seven of the ten requirements are VERIFIED; three are IMPLEMENTED with the open criteria listed in their sections. None is BLOCKED as a whole; one criterion of TW-007 is blocked by a product decision.

Security regression for every requirement: the complete security suite on the final tree (`39` §1: 494 declared, 494 executed, 0 FAIL / XFAIL / XPASS / SETUP_ERROR / INFRA_ERROR). Every Phase 2 HTTP test runs as a real, production-mode request through the fixture API with tenant-A, tenant-B, multi-membership, revoked-membership, partner-agency and platform principals.

## 2. Package A — TW-001 and TW-014 (search)

### TW-001 — Document search (BD-15, BD-16) — VERIFIED

**Change.** The owner-name search runs on the server. `DocumentsService` resolves owners whose first name, surname or full name match (employees, applicants, candidates; soft-deleted owners excluded) inside the caller's tenant bound and adds the match as one more AND term to the existing filters (document type, entity type, status, archive state, expiry, tenant selection and the policy predicate). The same `where` feeds the list, the total and the KPI tiles; the KPI code no longer overwrites the search `OR`. The frontend no longer filters the current page on the client. A shared helper (`common/search/name-search.ts`) normalises the term (BD-16: trim, collapse inner whitespace, case-insensitive, partial match).

**Files.** `backend/src/common/search/name-search.ts` (new), `backend/src/documents/documents.service.ts`, `backend/src/documents/dto/filter-documents.dto.ts`, `src/app/pages/documents/DocumentsCompliance.tsx`, `src/app/hooks/useDebouncedValue.ts` (new), locales (6 × `pages.json`, `errors.json`).

**Acceptance criteria → evidence.** All 14 approved criteria have a test in `24-phase2-search.test.mjs`: first name, surname, full name (`FN-DOCSRCH-FIRSTNAME/SURNAME/FULLNAME-01`), candidate and applicant full name (`-CANDIDATE-01`, `-APPLICANT-01`), mixed case (`-CASE-01`), repeated whitespace (`-WHITESPACE-01`), with document type (`-TYPE-01`, the reported defect), with entity type and status (`-COMBINED-01`), across pages (`-PAGES-01`), deleted owners (`-DELETED-OWNER-01`), cross-tenant (`-CROSS-01`), all authorized tenants (`-ALLTENANTS-01`), list total = KPI (`-KPI-01`). Normalisation: `name-search.selftest.mjs` (5). Browser: BR-DOC-01.

**Limitations.** An owner-name term that matches more than 5 000 owners in scope answers 400 `DOCUMENT.SEARCH_TOO_BROAD` (localized) instead of building an unbounded `IN` list. Accent-insensitive matching is deferred by BD-16. Documents have no export endpoint, so "relevant export operations" has nothing to align.

### TW-014 — Full-name search (BD-16, BD-29) — VERIFIED

**Change.** Employee search matches first name, surname, full name in either order (normalised per BD-16), partial names, employee number, e-mail and every field searched before. The search term is an AND term next to the tenant scope, the agency predicate and explicit sharing grants; it never replaces them. The applicant / candidate search uses the same helper (full name with middle name, whitespace) without widening its other fields.

**Files.** `backend/src/common/search/name-search.ts`, `backend/src/employees/employees.service.ts`, `backend/src/applicants/applicants.service.ts`.

**Evidence.** `FN-EMPSRCH-FIELDS-01` (each field), `FN-EMPSRCH-COMBINED-01` (status, drivers only, pagination), `FN-EMPSRCH-SCOPE-01` (tenant, deleted, agency grants, revoked membership), `FN-EMPSRCH-MULTI-01` (multi-tenant user with a different role per tenant), `FN-APPSRCH-FULLNAME-01`. Positive and negative controls in each. Browser: BR-EMP-02 (`"  ea1    SECFIXSON "` finds exactly one employee; KPI Total = 1).

**Limitations.** Same accent deferral (BD-16).

## 3. Package B — TW-010, TW-011, TW-012 (employees and applications)

### TW-010 — Default employee filters (BD-25) — VERIFIED

**Change.** The Employees page opens with status **Active** and tenant **All authorized tenants** (the server-derived BD-05 set, sent as the existing aggregate read; never an unrestricted query). Reset / Clear restores Active, all authorized tenants, an empty search and the default of every other filter. New `GET /employees/kpis` uses the list's own `listWhere`, so the KPI cards follow every applied filter. No filter persistence was added. The created-date range is applied on the server. The dashboard "total employees" card opens the list with `?status=ALL` so the number it shows matches.

**Files.** `backend/src/employees/employees.controller.ts`, `backend/src/employees/employees.service.ts`, `src/app/pages/employees/EmployeesList.tsx`, `src/app/hooks/useSuperUserTenantFilter.ts` (`defaultAll`), `src/app/pages/Dashboard.tsx`, `src/app/services/api.ts`, locales.

**Evidence.** `FN-EMPLIST-DEFAULT-01` (initial load), `-STATUS-CHANGE-01`, `-FILTERS-KPI-01` (search and other filters), `-RESET-01`, `-TENANTS-01` (single-tenant, multi-membership, revoked membership, platform administrator), `-UNAUTH-TENANT-01`, `-AGENCY-01`, `-AUTHZ-01`. Browser: BR-EMP-01 (default Active), BR-EMP-03 (Reset). The filter-based export calls the same `findAll`; the page exports selected rows only.

**Limitations.** None open for the approved criteria. Changing the tenant in the browser was exercised through the API, not the UI.

### TW-011 — Employee status filter (BD-26) — VERIFIED

**Change.** The selector offers All, Active, On Leave, Onboarding, Pending, Terminated (`EMPLOYEE_FILTER_STATUSES`, real enum values). Inactive and Suspended are not offered; rows that carry them remain stored and appear under "All". An unknown status or a malformed date answers 400 `EMPLOYEE.STATUS_INVALID` / `EMPLOYEE.DATE_INVALID` instead of 500. The Employee Document Explorer uses the same list. No edit form or lifecycle transition was changed.

**Files.** `backend/src/employees/employees.service.ts`, `src/app/utils/employeeStatus.ts` (new), `src/app/pages/employees/EmployeesList.tsx`, `src/app/pages/documents/EmployeeDocumentExplorer.tsx`, locales.

**Evidence.** `FN-EMPSTATUS-OPTIONS-01`, `FN-EMPSTATUS-INVALID-01`, `FN-EMPLIST-STATUS-CHANGE-01`; browser BR-EMP-01 (options exactly as approved).

### TW-012 — Emergency contact (BD-27) — VERIFIED

**Change.** The public application form hides the emergency-contact section and no longer requires it; the staff wizard makes it optional and keeps any value entered. Conversion of an applicant or candidate (single and bulk) checks completeness first — name and a phone number with at least six digits, taken from the request or from the stored application data, never fabricated — and refuses with 400 `APPLICANT.CONVERT_MISSING_EMERGENCY_CONTACT` (localized, names the missing part) **before any write**. The conversion dialogs pre-fill the stored values and mark them as required so staff can complete them in place.

**Files.** `backend/src/applicants/applicants.service.ts` (`conversionEmergencyContact()`), `src/app/components/applicants/ApplicantFormSteps.tsx`, `src/app/pages/public/PublicEmployeeApplication.tsx`, `src/app/pages/applicants/ApplicantProfile.tsx`, `src/app/pages/applicants/CandidateProfile.tsx`, locales.

**Evidence.** `FN-EMERG-PUBLIC-01`, `-STAFF-01` (existing values preserved), `-CONVERT-REFUSED-01` (no employee, applicant unchanged), `-CONVERT-OK-01` (value carried to the employee), `-BULK-01` (refused row gets no write, not even the agency pin). Existing conversion authorization and tenant tests in the suite still pass. Browser: BR-EMERG-01 (no section on the public form), BR-EMERG-02 (dialog marks it required and blocks confirmation).

**Limitations / observations.** Conversion as a whole is still not one database transaction (pre-existing); the new check runs before any write. Pre-existing and unchanged: converting a candidate with no nationality answers 500 (the employee column is NOT NULL); a fix needs a product rule. The staff "Add applicant" page has no emergency inputs (staff add them through Edit or at conversion). The public endpoint still stores emergency fields if a client sends them.

## 4. Package C — TW-007 and TW-009

### TW-007 — Expired document counter (BD-22) — IMPLEMENTED

**Change.** `backend/src/documents/document-expiry.ts` is the single expiry rule: a date-only expiry stays valid through the whole local day in Europe/Bratislava (DST-safe through `Intl`); a document is expired only after that day ends. Archived, soft-deleted and deleted-owner documents are excluded; vehicle documents stay separate. The rule drives the document list, the KPI tiles, the expiring list, the compliance service, reports and the dashboard. The dashboard document counters and the expired widget are now the Documents & Compliance list's own figures (`DocumentsService.expiryOverview`) for the same caller and tenant, and each card links to the list with the counted status and tenant. Frontend badges use the same Bratislava day count (`src/app/utils/documentExpiry.ts`).

**Files.** `backend/src/documents/document-expiry.ts` (new), `documents.service.ts`, `compliance/compliance.service.ts`, `reports/reports.service.ts`, `reports.controller.ts`, `reports.module.ts`, `src/app/pages/Dashboard.tsx`, `DocumentsCompliance.tsx`, `EmployeeProfile.tsx`, `CandidateProfile.tsx`, `utils/documentExpiry.ts` (new), `hooks/useSuperUserTenantFilter.ts`, locales.

**Evidence.** Fixed clocks: `document-expiry.selftest.mjs` (9: expiring today, expired yesterday, Bratislava midnight, summer and winter time, both DST transition dates). HTTP: `FN-EXPIRY-LIST-01`, `-SOON-01`, `-KPI-01`, `-DASHBOARD-01` (dashboard = list = KPI for three roles), `-EXCLUSIONS-01` (archived, deleted, deleted owner, renewed predecessor, vehicle), `-TENANTS-01` (single tenant, platform tenant selection, multi-tenant aggregate on the D&C counter, revoked membership), `-UI-01`.

**Pending (why IMPLEMENTED, not VERIFIED).**
1. **Dashboard-level aggregate counter for multi-tenant users — BLOCKED by a product decision.** The aggregate counter exists on Documents & Compliance (KPI = aggregated list, tested). The dashboard itself shows the active (or, for a platform user, selected) tenant and equals the list for that tenant. REV-038 deliberately refuses aggregate reads on the mixed dashboard (employee, applicant, pipeline and audit counters are not aggregate-safe). Showing only the document cards aggregated would put two tenant scopes on one page; how the dashboard presents that is a product decision, not something to invent (authorization §9). Recorded for Phase 3.
2. Dashboard → list navigation is verified by the API (same figures and the `tenantId` the card links with) and a source check (`FN-EXPIRY-UI-01`), not by a browser click.
3. The HTTP tests run on the real clock (guarded against crossing Bratislava midnight); the deterministic clock cases are in the self-test.

**Limitations.** A stored status EXPIRED (legacy; no current writer) still counts as expired. "Expiring soon" now includes the expiry day itself and excludes stored EXPIRED. The document digest cron (`notifications/document-digest.cron.ts`) keeps its own predicate (follow-up).

### TW-009 — Owner after verification and controlled reversal (BD-24) — VERIFIED

**Part A.** Verify and reject responses carry the same owner fields as the detail view (`ownerFields()`: owner name, owner identifier, owner tier, entity type and reference). The frontend keeps the enriched row.

**Part B.** `POST /documents/:id/revert-verification` with a concrete DTO (reason 1–1000 characters, not blank) and the new permission `documents:revert-verification`, registered through the existing permission synchronisation (`prisma/sync-permissions.ts`) and the seed list (`prisma/seed.ts`, `851e731`); no migration. It is granted to no role automatically: System Admin receives every permission by design; other roles only by an explicit grant in Roles & Permissions (the matrix shows the new action). The policy rule for the action is the same tenant-bound document check as every other action; the System Admin role name carries no cross-tenant authority (BD-01). Allowed transitions: VERIFIED → PENDING and REJECTED → PENDING (existing enum, no new status). The document row is locked and updated conditionally; a concurrent change answers 409 `DOCUMENT.STATE_CHANGED` / 400 `DOCUMENT.REVERT_NOT_ALLOWED`. An audit row (`REVERT_DOCUMENT_VERIFICATION`: actor, tenant, document, previous and new status, reason, timestamp, previous verifier and decision time; no file locator) is written in the same transaction before the decision fields are cleared. Compliance: an alert `DOCUMENT_VERIFICATION_REVERTED` is raised (HIGH when a completed workflow stage required the document type) and the response flags `workflowReview`; workflows are not rolled back. UI: "Return to pending" on the Documents & Compliance list, shown only with the permission, with a confirmation dialog and a mandatory reason, in six languages.

**Files.** `backend/src/documents/documents.controller.ts`, `documents.service.ts`, `document-access.policy.ts`, `dto/revert-verification.dto.ts` (new), `prisma/sync-permissions.ts`, `prisma/seed.ts`, `src/app/pages/documents/DocumentsCompliance.tsx`, `src/app/pages/roles/PermissionsMatrix.tsx`, `src/app/services/api.ts`, locales.

**Evidence.** Owner kept after approval and rejection, on reload, for employee-, applicant- and candidate-owned documents (`FN-VERIFY-OWNER-01`, `FN-VERIFY-OWNER-02`; browser BR-VERIFY-01). Reversal: `FN-REVERT-PERMISSION-01` (registered, held by System Admin only, six other roles and anonymous refused), `-VERIFIED-01`, `-REJECTED-01`, `-INVALID-01` (no reason, pending, archived, foreign tenant, unknown), `-CONCURRENT-01` (three parallel reverts → one success, one audit row), `-CONCURRENT-02` (revert racing archive, delete, renewal and a new decision, three rounds each: no lost update, status and audit agree), `-WORKFLOW-01` (stage flagged, not rolled back), `-UI-01`. The generic metadata endpoint still cannot change verification status (`DOC-META-STATUS-01`).

**Limitations.** "Return to pending" is offered on the Documents & Compliance list, not on the document detail page. A numeric reason is converted to text by the global pipe. A non-admin role with an explicit grant is supported by the policy but not exercised by an HTTP test.

## 5. Package D — TW-002, TW-003, TW-004

### TW-002 — Candidate entity filter (BD-17) — VERIFIED

**Change.** The documents filter accepts `entityType=CANDIDATE`. Classification is server-side from the existing applicant tier, resolved inside the caller's tenant bound: Candidate = documents of tier-CANDIDATE applicants; Applicant = applicant documents whose owner is not a candidate; Employee and the other types unchanged. No new entity type is stored. The list, search, pagination, KPIs, tenant and archive filters use the same predicate; the detail view reports the owner tier and the list shows an amber Candidate badge. Entity labels are localized (previously hard-coded English).

**Files.** `backend/src/documents/documents.service.ts`, `dto/filter-documents.dto.ts`, `src/app/pages/documents/DocumentsCompliance.tsx`, locales (`enums.json` × 6).

**Evidence.** `FN-CAND-FILTER-01` … `-09`, `FN-CAND-UI-01`, and the combined case in `FN-DOCSRCH-COMBINED-01`; browser BR-DOC-02.

**Semantic change (approved by BD-17).** `entityType=APPLICANT` no longer includes candidates. A candidate set above 20 000 in scope answers 400 `DOCUMENT.FILTER_TOO_BROAD`. Documents have no export endpoint.

### TW-003 — Document navigation context (BD-18) — IMPLEMENTED

**Change.** Opening a document from a list or a profile records the origin in this browser tab's `sessionStorage` under an opaque random token; the document URL carries only `?from=<token>`. The stored entry holds the validated origin path and view state (search, filters, sort, page, tenant). Return targets must be internal `/dashboard` routes (no scheme, `//`, backslash, traversal, encoded separators or control characters); anything else falls back to the page's default route. Profiles reopen the right tab through a whitelisted `?tab=`. Back, Cancel, Save and Delete on the preview and edit pages return to the origin. Entries are bounded (25 entries, 8 KB) and expire after 24 hours. Since `386f3b3` they are also cleared on logout, on a failed refresh, on login and after a tenant switch, so no other session or tenant restores them.

**Files.** `src/app/utils/navigationContext.ts` (new), `src/app/hooks/useNavigationContext.ts` (new), `src/app/services/api.ts`, `DocumentPreview.tsx`, `EditDocument.tsx`, `DocumentsCompliance.tsx`, `EmployeeProfile.tsx`, `ApplicantProfile.tsx`, `CandidateProfile.tsx`, `EmployeeDocumentExplorer.tsx`, `DocumentVerification.tsx`, `DocumentsDashboard.tsx`, `Dashboard.tsx`, `AttendanceSheet.tsx`, `ContractsTimeline.tsx`.

**Evidence.** `navigation-context.selftest.mjs` (8: safe and unsafe targets, opaque token, tampering, expiry and bounds, clearing and its wiring). `FN-NAV-01` … `-03` (source checks: no hard-coded return, every document link carries the context, tabs and list state restored). Browser: BR-NAV-01 (D&C with a search → document → refresh → Back restores the search; the URL carries only the token), BR-NAV-02 (tampered context → no external link), BR-NAV-03 (employee profile Documents tab → document → Back returns to that tab), BR-NAV-04 (logout clears the contexts; an old token restores nothing after a new login).

**Pending (why IMPLEMENTED, not VERIFIED).** Not yet demonstrated in a browser: opening from the Applicant and Candidate profiles and closing; pagination restore; the browser's own Back button (the checks use the page's Back control); a tenant switch in the UI (covered by the self-test wiring, not by a browser click).

**Limitations.** The context is per browser tab (a link copied to another tab falls back to the default route). The list view state is restored only on Documents & Compliance; the Employee Document Explorer, Dashboard, verification queue, documents dashboard, attendance and contracts pages return to the right path without restoring their own filters.

### TW-004 — Preview during metadata editing (BD-19) — IMPLEMENTED

**Change.** The metadata edit page shows the document beside the form on screens ≥ 1024 px (sticky preview) and as a collapsible panel on small screens (`aria-expanded`; the file is fetched only when opened). The preview is the shared `DocumentFilePreview` component over the protected-file API (`useProtectedFileUrl`: authorised stream, blob URL revoked on unmount); PDF and raster images inline, other types as an authorised download with a message. No file input: replacement stays in Renew.

**Files.** `src/app/components/documents/DocumentFilePreview.tsx` (new), `src/app/pages/documents/EditDocument.tsx`, `src/app/pages/documents/DocumentPreview.tsx`, locales.

**Evidence.** `FN-PREVIEW-01` (layout, collapsible, no replacement control), `FN-PREVIEW-02` (bytes from the authorised route; foreign tenant refused; no locator in metadata). Browser: BR-EDIT-01 (desktop two columns, inline blob preview, no file input), BR-EDIT-02 (mobile: collapsed by default, nothing loaded, expands on tap).

**Pending (why IMPLEMENTED, not VERIFIED).** Not yet demonstrated end to end: image preview, the unsupported-type message, a missing file, saving metadata while the preview stays open, Cancel returning to the origin from the edit page, and blob revocation (handled by the existing hook, not instrumented).

## 6. Pending acceptance criteria (all ten requirements)

| TW | Pending criterion | Kind |
|---|---|---|
| TW-007 | Aggregated dashboard counter for multi-tenant users | **BLOCKED** — product decision on mixed-scope dashboard (REV-038) |
| TW-007 | Dashboard → list in a browser | Browser check |
| TW-003 | Applicant / Candidate profile origins; pagination restore; browser Back button; tenant switch in the UI | Browser checks |
| TW-004 | Image, unsupported type, missing file, save with preview open, Cancel → origin, blob revocation | Browser / component checks |

**Phase 3 update (2026-12-05):** every criterion above was completed in Phase 3 Package B. The TW-007 aggregation was unblocked by approved decision 1.1. Criteria, evidence and the one remaining source-only item (the attendance entry point of TW-003) are in `45`; final results in `43`.

## 7. Localization and UI

Every new label, button, dialog, validation message, confirmation, empty state, error code and success message is present in en, ar, de, sk, ru and tr; `i18n:check-literals` and `ui:error-check` pass, and the key check shows no new missing key in the six supported locales (`39` §5). RTL: the new icons that point in a direction use `rtl:-scale-x-100`. The existing visual design system is used throughout (no new component library).

## 8. Out of scope and unchanged

No other TW item was started. No workflow, notes, notification, appointment or bulk-transaction feature was touched. No schema, migration, manifest, lockfile or dependency change. No production system, credential, bucket or data was accessed.

## 9. Corrections

- **2026-12-05 (Phase 3):** §1 previously cited "493 declared, 493 executed". The final Phase 2 suite count recorded in `39` §1 is **494 declared / 494 executed**; §1 now says so.
