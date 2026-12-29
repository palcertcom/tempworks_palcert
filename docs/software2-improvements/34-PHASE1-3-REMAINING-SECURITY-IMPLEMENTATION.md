# 34 — Phase 1.3 Remaining Security Implementation

| Field | Value |
|---|---|
| Branch | `claude/tempworks-software2-improvements` (PR #1: draft, open, unmerged) |
| Scope | Package A (REV-038 – REV-044) and Package B (SEC-06, SEC-08, SEC-10, SEC-21, SEC-22, SEC-25, SEC-29, SEC-30) |
| Production | Nothing deployed, no production system, credential, data, storage permission or database touched. No schema change, no migration, no new dependency |
| Related | `33` (review corrections), `35` (test results), `36` (release gate), `37` (functional readiness), `12` (role and tenant matrix), `29` (workflow path matrix) |

## 1. Commits

| Commit | Content |
|---|---|
| `f72c0f3` | REV-038 / REV-039: authorized tenant aggregation; operation-specific platform authority (`33` §2–§3) |
| `babde52` | REV-040: complete confidential response protection (`33` §4) |
| `aef7776` | REV-042: atomic approval decisions sharing the transition locks (`33` §6) |
| `7c94bf9` | B1 / B2: notification recipients and notification management (§2) |
| `871542b` | B3: report engine tenant predicate (§3) |
| `2d8aed5` | B4: attendance tenant gate and strict dates (§4) |
| `de3ea20` | B6: audit log scope (§6) |
| `b56fb9f` | B5: validated update bodies; company profile tenant checks (§5) |
| `6088cca` | Package B tests; 11 expectations removed after their invariants passed |
| `350a997` | Localized error codes (6 locales); `tenant-filter-check` accepts the hook options |
| `7f9ee6f` | REV-044 documentation correction |
| `fed807d` | REV-043: legacy workflow / pipeline DB harnesses updated (`35` §4) |
| `294c9fc`, `9ddeb6c`, docs commit | This document set and the doc updates |

## 2. B1 / B2 — notifications (SEC-06, SEC-25, SEC-29)

**Recipient model** (`backend/src/notifications/notification-audience.ts`):
1. `resolveEntityTenant(subject)`: the owning tenant of the entity the notification is about — employee, applicant / candidate, vehicle (own stamp, else agency tenant), agency, workflow, compliance alert, document (stamp, else its owner) and attendance record (stamp, else employee). An unknown subject or a lookup error returns `null` (never broadcast).
2. `tenantAudience(tenant, {roles, userIds, requiredPermission})`: candidates are users whose home agency is in the tenant plus ACTIVE memberships. Each must be a **current member** (`tenantMemberIds`: SUSPENDED / REMOVED excluded). The role is resolved **in that tenant** (`resolveTenantRole`, platform level ignored), the role filter uses the tenant role, and the event's permission must be held there (`resolveEffectivePermissions`; the tenant role "System Admin" holds all).
3. A subject without a tenant is a **platform event**: explicit recipients plus `platformRecipientIds` (active PlatformAdmin users) for role fan-out — never "every user with that role name in every tenant".

**Coverage.** `notifyUploaderAndRoles`, `notifyUsersByRoles`, `notifyUsers` and `notifyAllUsers(tenant)` use the audience. Every path that uses them is covered: upload, verification / rejection, expiry and expired tiers, renewal, workflow stage events, scheduled checks, outbox emails and the document digest (already home-tenant scoped). The notification row's `tenantId`, the de-duplication key and the email outbox entry all use the audience tenant.

**Broadcasts removed.** The critical-action audit alert (`audit-log.service.ts`) goes to the tenant's audience, or to platform recipients when the audited action has no tenant. The user bulk-import result goes to the actor's home tenant (or the actor alone), not to every user of every tenant.

**BD-08 (pending).** Platform staff are **not** added to tenant audiences; historical cross-tenant rows are not touched (`BD08-PLATFORM-NOTIFICATIONS` OBSERVED).

**Management (SEC-29, SEC-25).**
- Mark read / unread take the recipient (`{id, userId, deletedAt: null}`); another user's notification is a 404. Bulk read / unread / delete already filtered by recipient; `NOTIF-OWN-MANAGE-01` proves a mixed bulk list updates only the caller's row.
- Preferences: `parseNotificationPreferencesPayload` accepts `complianceDaysBefore` (integer 0–3650), `serviceKmBefore` (integer 0–1 000 000), `enableEmailNotifications`, `enableInAppNotifications` (booleans) and the event matrix (known event keys with boolean `in_app` / `email` / `sms`). Read-only echo fields (`id`, `userId`, timestamps, `meta`) are ignored so the UI's GET→PUT round trip works; anything else is 400 `NOTIFICATION.PREFERENCE_INVALID` and nothing is written.

**Residuals.** Scheduled vehicle checks notify the vehicle's agency managers (agency-scoped, therefore within the tenant) but have no tenant stamp of their own; scheduled expiry checks share the tested helper code but have no direct HTTP test (they run from cron). Both are listed in `35` §6.

## 3. B3 — reports (SEC-08)

**Engine predicate** (`backend/src/reports/report-tenant-scope.ts`, `reports.service.ts executeReport`):
- `reportTenantOf(caller)`: platform principal → unscoped (platform reporting); tenant caller → its session tenant; tenant caller without a tenant → 403 `REPORT.TENANT_REQUIRED`.
- Every table the report touches — the primary table **and every joined table** — receives `ownerTenant(row) = sessionTenant`. The owner tenant is the row's own stamp, else its owner's (person → own stamp, else agency; entity-typed rows → their EMPLOYEE / APPLICANT / AGENCY / ATTENDANCE owner; vehicle-scoped rows → the vehicle). A row whose tenant cannot be resolved is **excluded** (BD-09 decides corrections).
- The primary predicate is the **first** WHERE condition and is independent of the user's filters; a joined table's predicate is ANDed into its `ON` clause, so a foreign child row of an own parent never appears (`REP-JOIN-CROSS-01`).
- Independent of `TENANT_SAFE_REPORTS_ENABLED` and of the tenant pilot. The flag-gated "tenant-safe" engine still exists and receives the caller too.
- A table without a mapping is refused (`REPORT.SOURCE_NOT_TENANT_SCOPED`). `document_types` is global reference data and needs no predicate.

**Paths:** preview, run, export (Excel / PDF / Word; export also re-checks the source permission), counts (`total` uses the same WHERE), pagination, saved report definitions (visibility / sharing rules unchanged), joined sources.

**Mapped sources:** employees, applicants, agencies, documents, compliance alerts, visas, financial records, work permits, attendance records, vehicles, workshops, maintenance records, workflows, job ads; document types (global). No legitimate report source was removed.

## 4. B4 — attendance (SEC-10, SEC-22)

- `findEmployeeForMutationOrFail(employeeId, caller)`: a caller is required (403 `ATTENDANCE.CALLER_REQUIRED`); a non-platform caller needs a session tenant (403 `TENANT.MUTATION_TENANT_REQUIRED`); the employee is looked up with the session-tenant predicate (pilot-independent; 404 otherwise); a caller bound to an agency must match the employee's agency.
- `findRecordForMutationOrFail(id, caller)`: update, delete, attachment removal and clear go through the record's employee.
- **Every mutation** checks tenant and capability before writing: create (upsert), update, delete, bulk upsert, bulk-apply, month reset, supporting-document removal. Locked periods are checked as before.
- **Bulk:** every distinct employee and every date is validated **before the first write**. A mixed-tenant or partly invalid batch writes nothing.
- **Dates:** `strictDate` (format plus UTC round trip) rejects impossible dates such as `2026-02-30` (400 `ATTENDANCE.DATE_INVALID`); bulk-apply refuses the whole request when one listed date or a range bound is invalid instead of silently dropping it.
- **Export:** the Excel export renders only a company profile of the caller's tenant (404 otherwise).
- The new record is stamped with the employee's owner tenant when the pilot is off.
- `POST /attendance/bulk`: its DTO has no nested validation, so the whitelist strips `records` and the endpoint refuses every request (`BD42-ATT-BULK-UPSERT` OBSERVED). This pre-existing defect was **not** "fixed" into a working bulk path: BD-42 (pending) decides whether the endpoint is removed or completed. The service-level gate is in place regardless. No financial or bulk feature was added.

## 5. B5 — validated bodies (SEC-21)

| Endpoint | Before | After |
|---|---|---|
| `PATCH /employees/:id` | `Partial<CreateEmployeeDto>` (not whitelisted) | `UpdateEmployeeDto` (PartialType; `tenantId` stays SUPER-only in the service) |
| `PATCH /settings/job-types/:id`, `document-types/:id`, `notification-rules/:id` | `Partial<…>` | `UpdateJobTypeDto`, `UpdateDocumentTypeDto`, `UpdateNotificationRuleDto` |
| `PATCH /workflow/work-permits/:id` | `Partial<CreateWorkPermitDto>` | `UpdateWorkPermitDto` (without `employeeId`) |
| `PATCH /workflow/visas/:id` | `Partial<CreateVisaDto>` | `UpdateVisaDto` (without `entityType` / `entityId`) |
| `POST` / `PATCH /company-profiles` | raw body spread into Prisma | allowlist: string fields, boolean `isDefault`, `tenantId` only for the SUPER logic; wrong types 400 `COMPANY_PROFILE.INVALID_FIELD` |
| `PATCH /notifications/preferences` | raw body | typed allowlist (§2) |

**Inventory of remaining unvalidated bodies** (confirmed safe or out of scope, left unchanged):
- `PATCH /pipeline/stage-templates/:id` (`any`): `@PlatformOnly('OPERATOR')`; platform configuration, no tenant data.
- Other `any` / inline bodies reviewed in Phase 1.1–1.2 (documents, workflow, profile notes) already have explicit field handling (`22`, `29`).
- No other confirmed mass-assignment case was found. Further inventory is part of the dependency-free maintenance list in `36` §5.

**Open (decision needed).** Global job types, document types and notification rules are editable by tenant HR Managers. Proposed BD-48 (`08`).

## 6. B6 — audit logs (SEC-30)

- `auditTenantPredicate(scope)`: platform principal → none; tenant caller → `tenantId = sessionTenant`; no session tenant → no rows.
- Applied to the list, stats, detail (`/admin/tenant-audit/:id`), CSV export and retention preview. The `?tenantId=` and `userId` filters can only narrow (the export's `userId` filter previously replaced the visible-user restriction).
- The role **name** "System Admin" grants no cross-tenant view (BD-01). NULL-stamped audit rows are **not** attributed to any tenant (`LOG-NULL-TENANT-01`); they are visible to platform principals only. BD-09-style correction of historical rows is not done.
- Management actions: delete one / clear stay as Phase 1.2 (SEC-20: platform SUPER to clear; a foreign entry is a 404).

## 7. Localisation

New error codes have entries in all six locales (`src/i18n/locales/{en,ar,de,ru,sk,tr}/errors.json`): `attendance.CALLER_REQUIRED`, `attendance.DATE_INVALID`, `company_profile.INVALID_FIELD`, `company_profile.NOT_FOUND`, `notification.PREFERENCE_INVALID`, `report.SOURCE_NOT_TENANT_SCOPED`, `report.TENANT_REQUIRED`, `tenant.AGGREGATE_NOT_SUPPORTED`, `applicant.BULK_DELETE_NOT_PERMITTED`. No UI layout or identity change.

## 8. What Phase 1.3 does not change

- BD-02, BD-06, BD-07, BD-08, BD-09, BD-31, BD-42, BD-44, BD-45 and every other pending decision.
- Data: no backfill, no rewrite of NULL-stamped rows, no change to historical notifications or audit rows.
- Storage: no production object conversion (SEC-16 operational steps in `36` §3).
- Dependencies (`11` §6).
