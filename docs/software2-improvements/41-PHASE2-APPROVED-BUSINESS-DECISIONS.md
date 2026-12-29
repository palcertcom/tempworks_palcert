# 41 — Phase 2 Approved Business Decisions

| Field | Value |
|---|---|
| Authorization | Product owner, "TempWorks — Phase 2: Authorized Functional Development" |
| Authorization date | **2026-12-04** |
| Decisions approved | Eleven: BD-15, BD-16, BD-17, BD-18, BD-19, BD-22, BD-24, BD-25, BD-26, BD-27, BD-29 |
| Still binding (earlier approvals) | BD-01, BD-03, BD-05, BD-10, BD-11, BD-43, BD-46, BD-47 (`31`, `32`) |
| Everything else | **Pending.** This authorization approves no other decision (see §4) |
| Related | `08` (register), `38` (implementation), `39` (acceptance results), `02` / `37` (traceability) |

## 1. Approved decisions (verbatim)

The text below is the product owner's wording, reproduced without change.

### BD-15 — Document Search

The main document search must match:

- Existing searchable document fields.
- Document owner's first name.
- Document owner's surname.
- Document owner's full name.
- Employees.
- Applicants.
- Candidates.

Exclude documents belonging to soft-deleted owners.

Search must be implemented server-side and must work across all result pages.

### BD-16 — Name Search Normalization

Search must:

- Be case-insensitive.
- Normalize leading and trailing whitespace.
- Normalize repeated whitespace between words.
- Support partial-name matching.

Accent-insensitive and diacritic-insensitive matching is deferred.

Do not introduce PostgreSQL extensions, database migrations or new search infrastructure for accent normalization.

### BD-17 — Applicant and Candidate Filters

In Documents & Compliance:

- Applicant means applicants who are not classified as candidates.
- Candidate means applicants classified as candidates under the existing lifecycle model.

Use the existing applicant tier or lifecycle classification.

Do not create a new database entity type or duplicate candidate records.

### BD-18 — Document Navigation Context

Preserve:

- Originating page.
- Originating profile.
- Active tab.
- Search terms.
- Applied filters.
- Pagination, where applicable.

The context should survive page refresh wherever reasonably possible.

Validate return destinations against permitted internal application routes.

Do not introduce open redirects or confidential data into navigation URLs.

### BD-19 — Preview During Editing

The document metadata editing screen must include:

- Side-by-side document preview and metadata form on desktop.
- A collapsible document preview on mobile.
- Authorized access through the protected-file API.

File replacement remains exclusively within the existing Renew operation.

### BD-22 — Document Expiry Semantics

A document remains valid through the end of its expiry date.

The applicable business timezone is:

`Europe/Bratislava`

Requirements:

- A document becomes expired when its local expiry calendar day has ended.
- Exclude archived documents.
- Exclude soft-deleted documents.
- Exclude documents belonging to soft-deleted owners.
- Keep vehicle-document expiry separate from the ordinary employee/applicant/candidate document counter.

Preserve other existing document-status semantics unless separately authorized.

Handle timezone conversion and daylight-saving changes correctly.

### BD-24 — Controlled Verification Reversal

Introduce an independent permission:

`documents:revert-verification`

Authorized users must be able to return a VERIFIED/APPROVED or REJECTED document to PENDING, using the actual existing document status enum.

Requirements:

- Dedicated authorized operation.
- Mandatory reason.
- Complete audit record.
- Safe compliance-state recalculation.
- Preserve document owner, tenant and file.
- No automatic workflow rollback.
- Identify affected workflow states requiring further review through an existing appropriate mechanism.

Do not automatically grant the new permission to roles whose authorization has not been established.

Use the existing permission-management architecture.

Do not rely on arbitrary metadata updates to change verification status.

### BD-25 — Default Employee Filters

The default employee view must be:

- Employee status: Active.
- Tenant: All authorized tenants.

Reset or Clear Filters must restore these defaults.

Employee KPI counters must follow the current applied filters.

“All Tenants” must follow previously approved BD-05 and must never widen the principal's authorized scope.

### BD-26 — Employee Status Filter

The employee status selector must:

- Include ACTIVE.
- Include ON_LEAVE.
- Include ONBOARDING.
- Include PENDING.
- Include TERMINATED.
- Hide INACTIVE.
- Hide SUSPENDED.
- Retain an All status option.

Use the actual existing status enum and localized labels.

INACTIVE and SUSPENDED remain valid historical database statuses and must remain accessible through authorized views where appropriate.

Do not modify stored employee statuses merely because their filter options are hidden.

Do not remove existing lifecycle operations.

### BD-27 — Emergency Contact

Emergency contact information must:

- Be hidden during public application submission.
- Be optional when a staff member creates an applicant.
- Become mandatory when an applicant or candidate is converted into an employee.

Preserve all existing emergency contact information.

Use existing emergency contact fields and models.

Do not fabricate emergency contact values to satisfy validation.

When conversion is refused because emergency contact information is incomplete, the user must receive a clear localized message explaining what is missing.

### BD-29 — Employee Search

Employee search must support:

- First name.
- Surname.
- Full name.
- Employee number.
- Email address.
- All other currently supported search fields.

Use the normalization rules approved in BD-16.

Do not remove existing search capabilities.

## 2. Earlier decisions that remain binding

- BD-01: System Admin is a tenant administrator, not a platform administrator.
- BD-03: No implicit master-tenant authority.
- BD-05: All Tenants means all explicitly authorized tenants for the requested action.
- BD-10: Employee sharing does not automatically share confidential documents.
- BD-11: One-time forced reauthentication at a future authorized deployment.
- BD-43: Preserve the approved Option A session model.
- BD-46: All personal images are private; approved public branding remains public.
- BD-47: Confidential storage locators must not appear in client responses.

## 3. How each decision was implemented

| BD | Requirement | Implementation (where) | Package / commits | Automated evidence |
|---|---|---|---|---|
| BD-15 | TW-001 | Server-side owner-name predicate in `DocumentsService` (first name, surname, full name of employee / applicant / candidate owners; soft-deleted owners excluded); KPIs use the same predicate; client-side page filtering removed | A — `1bf618e`, `aa02f35` | `24-phase2-search.test.mjs` (FN-DOCSRCH-*), `name-search.selftest.mjs`; browser BR-DOC-01 |
| BD-16 | TW-001, TW-014 | Shared normalisation (`trim`, collapse inner whitespace, case-insensitive, partial match); no `unaccent`, no migration, no new infrastructure | A — `1bf618e` | `name-search.selftest.mjs`; FN-DOCSRCH-*, FN-NAMESRCH-*; browser BR-EMP-02 |
| BD-17 | TW-002 | `entityType=APPLICANT` = applicant rows whose tier is not CANDIDATE; `entityType=CANDIDATE` = tier CANDIDATE; resolved inside the caller's tenant bound; no new entity type, no duplicate records | D — `c1d2dc0`, `eabde94` | `27-…` FN-CAND-FILTER-01…09; browser BR-DOC-02 |
| BD-18 | TW-003 | Opaque `?from=<token>` (24 hex) + per-tab `sessionStorage` entry holding the validated origin path and view state (search, filters, sort, page, tenant); profile tabs in `?tab=` (whitelisted); destinations validated (`/dashboard/*` only, no scheme, `//`, `\`, traversal, encoded separators or control characters) | D — `c1d2dc0`, `eabde94` | `navigation-context.selftest.mjs` (7), `27-…` FN-NAV-01…03; browser BR-NAV-01/02 |
| BD-19 | TW-004 | `EditDocument`: two columns on ≥1024 px with a sticky preview; collapsible preview (`aria-expanded`) on mobile, fetched only when opened; preview through the protected-file API (`useProtectedFileUrl`, blob URL); no file input (replacement stays in Renew) | D — `c1d2dc0`, `eabde94` | `27-…` FN-PREVIEW-01/02; browser BR-EDIT-01/02 |
| BD-22 | TW-007 | `document-expiry.ts`: valid through the end of the expiry day in Europe/Bratislava (DST-safe via `Intl`); archived, soft-deleted and deleted-owner documents excluded; vehicle documents separate; one predicate for list, KPI, dashboard, compliance and reports | C — `9c72c5a`, `7a2c23b` | `document-expiry.selftest.mjs` (9, fixed clocks incl. DST), `26-…` FN-EXPIRY-* |
| BD-24 | TW-009 | `POST /documents/:id/revert-verification` guarded by the new permission `documents:revert-verification` (registered through the existing permission synchronisation; granted to no role automatically — System Admin by the policy's existing rule); reason 1–1000 non-blank; row lock + conditional update; owner, tenant and file preserved; transactional audit row; compliance alert `DOCUMENT_VERIFICATION_REVERTED` for affected workflow review; no automatic workflow rollback | C — `9c72c5a`, `7a2c23b` | `26-…` FN-REVERT-*; browser BR-VERIFY-01 |
| BD-25 | TW-010 | Defaults: status Active, tenant "All authorized tenants" (BD-05 set, never wider); Reset / Clear restores both; `GET /employees/kpis` uses the list's own predicate so KPIs follow the filters | B — `5e5249b`, `c3447d5` | `25-…` FN-EMPDEF-*; browser BR-EMP-01/03 |
| BD-26 | TW-011 | Selector: ACTIVE, ON_LEAVE, ONBOARDING, PENDING, TERMINATED and All; INACTIVE / SUSPENDED hidden from the selector but still stored, returned by "All" and by authorized views; invalid status → 400 `EMPLOYEE.STATUS_INVALID`; same list in the Employee Document Explorer; no lifecycle operation removed | B — `5e5249b`, `c3447d5` | `25-…` FN-EMPSTATUS-*; browser BR-EMP-01 |
| BD-27 | TW-012 | Public form hides the section; staff create optional; conversion (single and bulk) refused with 400 `APPLICANT.CONVERT_MISSING_EMERGENCY_CONTACT` (localized, names the missing parts) before any write; values from the request or the stored application data, never fabricated; existing values preserved | B — `5e5249b`, `c3447d5` | `25-…` FN-EMERG-*; browser BR-EMERG-01/02 |
| BD-29 | TW-014 | Employee search: first name, surname, full name (BD-16 normalisation), employee number, email and every field searched before | A — `1bf618e`, `aa02f35` | `24-…` FN-NAMESRCH-*; browser BR-EMP-02 |

Details, limitations and file lists: `38`. Test results: `39`.

## 4. Decisions that stay pending

Not approved by this authorization and not assumed anywhere in the Phase 2 code:

- Release-gate decisions: BD-02 (production configuration), BD-07 (general permission AND / OR semantics), BD-09 (historical data remediation), BD-14 (dependency maintenance; REV-049), BD-44 (distributed authentication throttling), BD-45 (legacy tenantless users), BD-48 (global configuration authority).
- All other functional decisions: BD-04, BD-06, BD-08, BD-12, BD-13, BD-20, BD-21, BD-23, BD-28, BD-30 – BD-42 (workflow, notes, notifications, appointments, attendance and transactions).

Where Phase 2 work touched one of these areas it kept the current behaviour: notification audiences keep the pending BD-08 semantics (REV-046); tenantless sessions are refused rather than given new BD-45 semantics (REV-047); dependency findings stay in the maintenance inventory (REV-049).
