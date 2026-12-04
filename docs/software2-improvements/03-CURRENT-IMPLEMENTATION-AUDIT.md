# 03 — Current Implementation Audit

Inspected commit: `63527e88f8b4b93c02cddeb78912b69be2028526`. This document records Phase 0 Step 1 (repository verification) and Step 2 (architecture review). Per-requirement evidence is in `02`; security analysis is in `04`; execution results are in `07`.

## 1. Repository verification (Step 1)

| Check | Result | Evidence |
|---|---|---|
| Repository origin | `https://github.com/palcertcom/tempworks_palcert` (fetch and push) | `git remote -v` |
| Visibility / access | Private repository; this session has read and push access. The default branch is `main`. | GitHub REST API (`gh api repos/palcertcom/tempworks_palcert`) |
| Baseline availability | `63527e88f8b4b93c02cddeb78912b69be2028526` is present locally and is the tip of `origin/main` | `git rev-parse HEAD origin/main` → both `63527e8…` |
| `main` vs verified baseline | **Identical**: no divergence to report | as above |
| Working tree at start | Clean | `git status --short` (empty) |
| Existing branches | `main`, `claude/kind-sagan-eq13k0` (remote and local). Neither was modified. | `git branch -a` |
| History | 5 commits: `8979db8` Initialize TempWorks import, `4a90a8d` Import exact TempWorks source snapshot, `396190b` Stream SQL and uploaded files as ZIP downloads, `1a0280f` Show streaming backup progress…, `63527e8` Remove legacy backup controls from the download screen | `git log --oneline` |
| Development branch | `claude/tempworks-software2-improvements` created from `63527e8`; it did not previously exist locally or on the remote | `git branch -a` before creation |
| CI workflows | One workflow: `.github/workflows/backend-image.yml`, trigger `workflow_dispatch` **only** (manual). It builds the backend Docker image and runs `backend/scripts/ci/verify-production-image.sh`. There is no PR or push CI, so no automated checks run on pull requests. | file content |
| CI availability | GitHub Actions runs for this repository were refused with a billing / spending-limit error during Phase 0, so CI could not be used as evidence. This is an environmental blocker (see `07` §6). | GitHub API response during Phase 0 |
| PR template | None (`.github/` contains only `workflows/`) | `ls .github` |

Because the history starts with an "exact source snapshot" import, several historical commit references in the existing docs (for example `c04c98a`, `5bffa16`) **do not exist in this repository**. Claims tied to them were re-verified against the code (§4).

## 2. Technology stack

| Layer | Technology (version from `package.json`) | Notes |
|---|---|---|
| Frontend | React with `react-router` 7.13.0, Vite 6.3.5, Tailwind CSS 4.1.12, Radix UI primitives, `i18next` ^26 / `react-i18next` ^17 | Single-page app under `src/app` (`routes.ts`, `pages/*`, `components/*`, `services/api.ts`, `hooks/*`, `contexts/*`). **No frontend `tsconfig.json`**: Vite transpiles without type checking, so frontend type errors are not caught anywhere (see `07`). |
| Backend | NestJS ^10, Prisma ^7 (7.5.0 installed) with `@prisma/adapter-pg`, PostgreSQL, `class-validator` ^0.14, `passport-jwt`, `@nestjs/schedule` ^4, `nodemailer` ^8 | `backend/src/*`: 31 top-level modules (agencies, applicants, application-drafts, attendance, auth, backup, common, company-profiles, compliance, contracts, documents, email, employee-work-history, employees, finance, job-ads, logs, notifications, pipeline, prisma, profile-notes, recycle-bin, reports, roles, saas, settings, tenants, users, vehicles, workflow, plus `app.module.ts`/`main.ts`). |
| Database schema | `backend/prisma/schema.prisma`: 2,710 lines, 82 models, 34 enums | Some tables and columns exist only through raw DDL (see §3.3). |
| Localization | Locales `en`, `sk`, `de`, `ru`, `ar` (RTL), `tr` under `src/i18n/locales/<lng>/<namespace>.json`, plus the dev-only `pseudo` locale. The backend has its own catalogs for notifications and errors. | `i18n:check-*` scripts exist (see `07`). |
| Tests | No unit-test framework is configured: no `*.spec.ts`, no jest or vitest config; `@nestjs/testing` is declared but unused. Verification is done by static Node checks (`scripts/*.mjs`, root `package.json`) and DB-backed ts-node harnesses (`backend/scripts/saas/phase2/*`, `saas:*` npm scripts) that require a SAFE-classified database. | see Appendix B.10 |
| Runtime | Node v22.23.5 and npm 10.9.9 in the Phase 0 environment | `node -v`, `npm -v` |

## 3. Architecture review (Step 2)

### 3.1 Frontend routes and components

- Routing is in `src/app/routes.ts` (react-router 7). Dashboard pages live under `/dashboard/*`, with areas `employees`, `applicants` (leads), `candidates`, `documents-compliance`, `workflows`/`pipelines`, `attendance`, `finance`, `reports`, `settings`, `notifications`, `recycle-bin`, `tenants`, `users`, `roles`, `vehicles`, `job-ads`, `logs`. The public application form is under `pages/public/*`.
- The API client is a single module `src/app/services/api.ts` (axios-style wrappers per area). It refreshes tokens pre-emptively but does not refresh the cached `current_user` (see TW-025 §2.4).
- Tenant selection for platform users uses `hooks/useSuperUserTenantFilter.ts` (used by 21 pages) and `components/ui/tenant-filter-select`.
- The design system is Tailwind plus Radix-based UI primitives in `src/app/components/ui/*`. Phase 3+ UI work must reuse these components (governance §2).

### 3.2 Backend modules, controllers and services

- Every module follows NestJS controller → service → Prisma. Guards: global `JwtAuthGuard` (`@Public()` opt-out) and `RolesGuard`:
  - `@Roles(...)` and `@RequirePermission(...)` are **OR**-combined (`roles.guard.ts:47`).
  - The role **name** "System Admin" bypasses all checks (`roles.guard.ts:45`).
- The global `ValidationPipe` is `{ whitelist: true, forbidNonWhitelisted: false, transform: true, enableImplicitConversion: true }` (`main.ts:686-693`). Bodies typed as `Partial<Dto>`, intersections, inline object types or `any` have reflected type `Object`, so they are **not validated or whitelisted**. This was confirmed by running the compiled controllers through the real pipe (see `04` SEC-02 and SEC-21).

### 3.3 Prisma schema and database migrations

The baseline uses four migration mechanisms:
1. **Folder migrations** `backend/prisma/migrations/<name>/migration.sql` (plus `migration.down.sql` for `saas_phase*`). These are applied by `prisma migrate deploy` in `backend/docker-entrypoint.sh`. There are 13 migration folders. `backend/prisma/migrations/` also holds 28 loose `.sql` files that `migrate deploy` does not apply, and there are 14 further `.sql` files directly in `backend/prisma/`.
2. **Loose SQL files with `run-*.ts` runners**, exposed as 36 `db:migrate:*` npm scripts (including `db:migrate:all`).
3. **Boot-time DDL** in `main.ts` (for example the attendance lock unique index, see TW-026 B4).
4. **`PrismaService.healAdditiveDrift`** (`backend/src/prisma/prisma.service.ts`): additive raw DDL at startup for `documents.archivedAt/archivedBy`, `employment_contracts`, `storage_purge_queue`, `notification_email_outbox`, and others. Some of these are not modelled in `schema.prisma`.

Phase 1+ migrations will follow mechanism 1 with a down file, keep `healAdditiveDrift` consistent where a table is heal-managed, and never drop data.

### 3.4 Authentication and authorization

- JWT access and refresh tokens. The payload is `{ sub, email, role, tenantId?, membershipId? }`. `JwtStrategy.validate` falls back to `user.agency.tenantId` when the token has no tenant (`jwt.strategy.ts:127`).
- There are two login paths. Legacy `POST /auth/login` accepts client-supplied `tenantId`/`membershipId` without a membership check (SEC-01). `loginV2` is used only when `TENANT_LOGIN_REQUIRED === 'true'`. `refreshTokens` drops the tenant (`auth.service.ts:~569`), and the 2FA path does not carry the session tenant.
- RBAC: roles with permission keys (`roles` module, `sync-permissions.ts`). The frontend gates via `canEdit/canView` helpers; the `rbac:check` script verifies that all 49 frontend permission keys are seeded.
- Platform authority: `isPlatformAuthority` = a `PlatformAdmin` row **or** role name "System Admin" (`super-user-tenant-filter.ts:30-37`). The ADR-005 `pa: true` claim exists only on the separate platform-admin controller and guard (`saas/platform-admin/*`). It is not used by the tenant-data endpoints.

### 3.5 Tenant context and tenant isolation

- The SaaS "pilot" (`getPilotScope().tenantWhere()`, `TenantPrismaService`, ALS context) returns `{}` unless `TENANT_PRISMA_PILOT_ENABLED` is set **and** `classifyRuntimeEnv()` classifies the environment as SAFE_CLONE or SAFE_STAGING. `NODE_ENV=production` is classified UNSAFE_PRODUCTION, so **the pilot is inert in production by design**.
- Production isolation therefore depends on per-endpoint helpers:
  - `activeTenantWhere(caller)`;
  - the entity-tenant gates `isSameTenantAsCaller`, `resolveEntityTenantId` and `findByEntity`;
  - `buildSuperUserTenantWhere*`;
  - `callerTenantWhere`.
  
  These are applied inconsistently; the gaps are listed in `04`.
- There is no master-tenant concept in the data model. Cross-tenant visibility exists only for platform authority and multi-membership users.

### 3.6 Employee and candidate lifecycle

- `Applicant` rows have `tier` `LEAD` ("Applicant" in the UI) or `CANDIDATE`. Promotion changes the tier. `convertToEmployee` (`applicants.service.ts:~1520-1660`) creates an `Employee`, re-links documents (`document.updateMany`, L1651-1658) and copies selected fields. It does **not** copy `jobTypeId` (TW-013) and does **not** re-link profile notes (TW-018).
- `Employee.status` uses the enum `ACTIVE, INACTIVE, PENDING, ONBOARDING, TERMINATED, ON_LEAVE`. `TERMINATED` is also set automatically by the contracts status sweep (`contracts/contract-status.cron.ts`).

### 3.7 Workflow templates and execution

- There are two generations:
  - Legacy `workflow` module: `EmployeeStage`, `StageTemplate`.
  - The newer `pipeline` module, exposed under `/workflows`: `Workflow`, `WorkflowStage`, `WorkflowStageRequiredDoc`, `CandidateWorkflowAssignment`, `CandidateStageProgress`, `CandidateStageApproval`, `CandidateStageNote`.
- `Workflow.tenantId NULL` denotes global templates. Scoping relies on `workflowReadWhere()`/`workflowMutateWhere()`, which are pilot-only, so it is inert in production (TW-024).
- Stage transitions: `advanceToStage` holds the approval gate. `updateProgress` can set `COMPLETED` without it (TW-016, D16-1).

### 3.8 Document storage and lifecycle

- `Document` (`schema.prisma:805-862`) has a polymorphic owner `entityType` + `entityId` (no FK) and a nullable, denormalised `tenantId`.
- Statuses: `PENDING`, `VERIFIED`, `REJECTED`, `EXPIRED`. Archive (`archivedAt`) is heal-managed, soft delete is `deletedAt`, renewal is `renewedFromId`.
- Storage (`common/storage/storage.service.ts`): DigitalOcean Spaces with `ACL: 'public-read'` (L163), or local `/uploads` served statically (`main.ts:705`). The ADR-006 private storage and signed URLs are **accepted but not implemented**.
- `readDocumentBytes` (L553-575) and `createBulkDownloadArchive` (L1464-1512) apply the entity-tenant gate in production. The update, verify, renew, archive and delete paths do not (`04` SEC-05).

### 3.9 Contract attachments

- `EmploymentContract` (heal-managed table) has `documentId` linking to a `Document`. `syncFromDocument` creates or updates contracts from uploaded contract-type documents (`system_settings['contracts.documentTypeIds']`).
- The end-contract flow stores the termination document in the same `documentId` field, overwriting the original contract's link (TW-006 bug).
- Work-history attachments (`EmployeeWorkHistoryAttachment`) are a separate file store with their own purge-on-delete behaviour.

### 3.10 Notes and reminders

- There are two disjoint stores: `ProfileNote` (owner `EMPLOYEE|APPLICANT|CANDIDATE`; `/profile-notes`, which has **no RBAC decorator**, SEC-19) and `CandidateStageNote` (per stage progress, cascade-deleted when an assignment is disconnected).
- No reminder model exists.

### 3.11 Notification scheduler, outbox, deduplication and digest

| Mechanism | What it does |
|---|---|
| `NotificationsSchedulerService` | 6-hour `setInterval` scan plus a scan on every boot (document expiry tiers `[60,30,14,7]`, contracts, pipeline, compliance). |
| `DocumentDigestCron` | Daily digest at 08:00 Europe/Bratislava. |
| Birthday cron | Writes `notification.create` directly, bypassing preferences. |
| Email outbox `notification_email_outbox` | Raw DDL, no `notBefore` column; 60-second worker, 50 rows per tick. |

- Transactional emails (activation, password reset, 2FA) go directly through `EmailService`, bypassing the outbox.
- Deduplication probes look up `relatedEntityId = documentId`, while the writer stores `entityId`, so dedup never matches (AD-1).
- `EmailService.sendMail` resolves on failure, so outbox retries never trigger (AD-2).
- Recipient tenant narrowing (`narrowingTenantId()`) is null in production, so document notifications go to SA/HRM/CO users in **all** tenants (SEC-06).

### 3.12 Attendance and financial transactions

- Attendance: `AttendanceRecord`, per-employee lock periods (`attendance_locked_periods`), `bulkApply` (one employee, many dates) and `bulkUpsert` (`POST /attendance/bulk`). Because of the validation pipe, `POST /attendance/bulk` always returns 400 (B1).
- Finance: `FinancialRecord` and a global `FinanceTransactionType` catalog. There is no bulk path and no period lock.

### 3.13 Audit logging

- Use `TenantAuditLogService.write` for new tenant-scoped audit rows (`backend/src/saas/audit/tenant-audit-log.service.ts:79`; it never throws).
- `AuditLogService.log` (`backend/src/logs`) is the legacy writer used by older modules (for example the recycle bin, which writes without `tenantId`).
- The audit-log read and RBAC tenant binding harnesses pass (see `07`).

### 3.14 Localization

- i18next namespaces per locale. All six production locales are expected to carry every key.
- Baseline gaps: 32 `settings.directZip.*` keys are missing in `de`/`ru`/`sk`/`tr`, the pseudo locale is incomplete, and 6 backend notification event keys (12 title/body entries) have no EN catalog entry (see `07`).
- New UI text in Phase 1+ must be added to all six locales.

### 3.15 Existing automated tests

See Appendix B.10 and `07`. In summary:
- 26 static frontend/backend `.mjs` checks;
- `saas:validate` (6 suites);
- scanners (`saas:scan`, `saas:scan:raw-sql`, `saas:scan:annotations`, `saas:schema-lint`);
- about 30 DB-backed isolation, equivalence and mutation harnesses. These exercise **pilot-ON** mode only, so they do not prove production isolation (I-2).

## 4. Historical documentation verified against the current code

The instruction was "Do not rely exclusively on historical documentation". These are the checked claims:

| Document | Claim | Current code at `63527e8` | Verdict |
|---|---|---|---|
| `docs/security/TENANT_FILE_ISOLATION_FIX.md` | Fix for cross-tenant `GET /documents/:id/file` and bulk download is "prepared, not deployed" (commit `c04c98a`) | Entity-tenant gate **is present** in `readDocumentBytes` (L567-570) and `createBulkDownloadArchive` (L1476-1481). Commit `c04c98a` does not exist in this repository (snapshot import). | Code fixed in baseline; **production deployment status NOT_YET_VERIFIED** |
| `docs/adr/ADR-006-private-file-storage-and-signed-urls.md` (Accepted) | All objects private, signed URLs, tenant-prefixed keys, ClamAV `scanStatus` | `storage.service.ts:163` still `ACL: 'public-read'`; no `scanStatus` in schema; keys `documents/<entityType>/<entityId>/…` without a tenant prefix | **Not implemented** (SEC-16) |
| `docs/adr/ADR-005-platform-admin-access-model.md` (Accepted) | Platform admin signalled by `pa: true` JWT claim after step-up MFA | Only the `saas/platform-admin` controller and guard check `pa`. Tenant-data endpoints use `isPlatformAuthority` (PlatformAdmin row **or role name "System Admin"**) | **Partially implemented**; "System Admin" bypass not covered by the ADR (SEC-11) |
| `docs/adr/ADR-004-tenant-context-and-prisma-enforcement.md` (Accepted) | Prisma-level tenant enforcement (Redis-cached tenant resolution) | Enforcement exists only as the pilot, inert in production. No Redis dependency found in `backend/src` or `backend/package.json`. | **Not active in production** (SEC-03) |
| `docs/adr/ADR-007-reports-query-isolation.md` (Accepted) | Reports isolated per tenant | Tenant-safe engine only behind `TENANT_SAFE_REPORTS_ENABLED` (default false); legacy engine has no tenant predicate | **Conditional** (SEC-08) |
| `docs/audits/TENANT_ISOLATION_AUDIT_2026_PHASE3.md` follow-up R-5 | DTOs "verified not to declare `tenantId`"; `dto-tenant-whitelist-check.mjs` bans the unsafe pattern | True for class DTOs, but the premise "whitelist strips undeclared fields" is false for `Partial<…>`/intersection/inline bodies (about 60 parameters). Probe: `PATCH /documents/:id` keeps `tenantId`, `entityId`, `fileUrl`, `status`. | **Claim incomplete** (SEC-02, SEC-21) |
| Same audit R-1..R-4 | Dashboard counters scoped by tenant | `dashboard-counter:check` passes; dashboard expired count still includes archived documents (TW-007) | Tenant part holds; archived part is a separate bug |
| `docs/saas/phase0/*` (tenant isolation rules, runtime invariants) | Pilot must be off in production | Confirmed by `env-safety` classification | Holds; consequence documented in `04` |

## 5. Confirmed bug register (functional and data-integrity)

Security defects are registered separately in `04` §4. "Static" = proven by code reading; "executed" = reproduced in-process or against the fixture.

| ID | Requirement | Defect | Evidence | Proof |
|---|---|---|---|---|
| BUG-01 | TW-001 | Owner-name filter is applied client-side to the current page only. KPI "Valid"/"Expired" tiles drop the search predicate (a literal `OR` overwrites `where.OR`). | `DocumentsCompliance.tsx:267-312`; `documents.service.ts:497,501` | static |
| BUG-02 | TW-007 | The dashboard expired counter includes archived (renewed) documents, uses a different tenant predicate from the list, and the widget uses a third predicate | `reports.service.ts:1582-1587`; `documents.service.ts` `buildWhere` | static |
| BUG-03 | TW-009 | Owner name/number disappear after approve/reject (the response lacks owner enrichment and replaces the row) | `documents.service.ts` `verify`; `DocumentsCompliance.tsx:320,332`; `DocumentPreview.tsx:73,93,239` | static |
| BUG-04 | TW-011 | The status filter offers `SUSPENDED` (not an `EmployeeStatus` value → HTTP 500 → empty list) and omits `TERMINATED` | `EmployeesList.tsx:36`; `schema.prisma:29-36`; `employees.service.ts:134` | static |
| BUG-05 | TW-014 | Full-name search ("First Last") never matches; no whitespace normalisation (employees, applicants, candidates) | `employees.service.ts:126`; `applicants.service.ts:336-388` | static |
| BUG-06 | TW-006 | The end-contract termination upload overwrites the contract's `documentId`; `renew()` never syncs contracts; contract soft delete leaves the document linked | `contracts.service.ts`; `documents.service.ts` (only L901/L1048 call contracts sync) | static |
| BUG-07 | TW-016 | Approval bypass via `PATCH /workflows/progress/:id` → COMPLETED (D16-1); approver vs `requiresApproval` deadlock (D16-2); non-atomic transition; stage required documents not enforced | `pipeline.service.ts:1289-1535, 1618`; `WorkflowSettingsPage.tsx:294` | static |
| BUG-08 | TW-018 | Conversion does not re-link profile or stage notes. Disconnecting a workflow hard-deletes the assignment and cascades to the notes. APPLICANT vs CANDIDATE `ownerType` split. | `applicants.service.ts:1651-1658` (documents only); `pipeline.service.ts:1028-1035`; `schema.prisma:1633,1674`; `ApplicantProfile.tsx:1788` vs `CandidateProfile.tsx:1791` | static |
| BUG-09 | TW-023 | AD-1: document expiry dedup never matches (`documentId` probe vs `entityId` stored), so a notification goes out every 6 hours | `notifications.service.ts:1810-1825, 1913-1922, 1959` | static |
| BUG-10 | TW-021/023 | AD-2: `EmailService.sendMail` resolves on provider/network failure, so outbox rows are marked SENT and retries never happen. AD-3: rows stuck in SENDING are never reclaimed. | `email.service.ts:231-239`; `notification-email-worker.service.ts:109,194-205` | static |
| BUG-11 | TW-026 | B1: `POST /attendance/bulk` always returns 400 (`records` stripped by the validation pipe) | `attendance.controller.ts:96-103`; DTO run through the pipe returned `{}` | **executed in-process** |
| BUG-12 | TW-026 | B4: per-employee lock rows collide with the `UNIQUE(tenantId, year, month)` constraints; boot DDL recreates the old unique | `schema.prisma:1793`; `saas_phase249…/migration.sql:41-50`; `main.ts` | static; fixture harness `phase249` 12/13 PASS (case 8 failed, see `07`) |
| BUG-13 | TW-012 | The Review step and printable summary read the non-existent `d.emergencyContact`, so the emergency block is always empty | `ApplicantFormSteps.tsx:2638, 2788` | static |
| BUG-14 | TW-016 | `WorkflowStageDetailsPage` calls `workflowApi.toggleFlag(id, bool, reason)`, but the client signature is `(progressId, { flagged, reason })`, so the body is a boolean | `WorkflowStageDetailsPage.tsx:167`; `api.ts:1778` | static |
| BUG-15 | TW-013 | `convertToEmployee` does not copy `jobTypeId`, so every converted employee has no job category | `applicants.service.ts:1570-1615` | static |
| BUG-16 | TW-015 | Stage-details payload includes soft-deleted and private notes (no `deletedAt`/`isPrivate` filter) | `pipeline.service.ts:1692-1696, 1842` | static |
| BUG-17 | TW-005 | Archived, rejected and expired documents can satisfy "required document" checks in pipeline/workflow summaries | `pipeline.service.ts:1729-1749`; `workflow.service.ts:263-266` | static |
| BUG-18 | TW-026 | B7: `BulkFillModal` ignores backend `skipped_locked`/`errors` and always reports success; its strings are hard-coded English | `AttendanceSheet.tsx:266-418, 319` | static |

## 6. Phase 0 limitations

- Production configuration (`NODE_ENV`, `TENANT_LOGIN_REQUIRED`, `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_ENABLED`, `JWT_SECRET` presence, storage driver) is **unknown**. Severity statements that depend on it are marked conditional.
- Production data (row counts per status, `Document.tenantId` drift volume, legacy lock rows) was not examined: production DB access is forbidden.
- No HTTP-level end-to-end run against a booted application was performed. Runtime evidence comes from in-process probes and the DB harnesses (`07`).

## Appendix B — Detailed architecture notes from the Phase 0 audit

The sections below are taken from the Phase 0 audit notes; only the heading levels were normalised. The errata in `02` apply: statements that DB harnesses were "not run" are superseded by `07`. One more erratum for B.10: ESLint is not a project dependency, and the repository has no ESLint configuration. `npm run lint` in `backend/` therefore resolved to an ESLint 10.1.0 installed globally in the Phase 0 environment (`/opt/node22/bin/eslint`), which requires `eslint.config.js` and exits 2 (see `07`). Lint is effectively not configured for this repository.

### B.1 Authentication, authorization and tenancy

> Source: Phase 0 audit notes `A6-security-tenancy.md` lines 24-67, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.


##### 1.1 Authentication (`backend/src/auth`)

| Item | Location | Notes |
|---|---|---|
| Global guards | `auth/auth.module.ts:28-29` | `APP_GUARD` JwtAuthGuard + RolesGuard (plus ThrottlerGuard in `app.module.ts:83`). `@Public()` opts out. |
| JWT extraction | `auth/strategies/jwt.strategy.ts:37-41` | Bearer header. Secret `process.env.JWT_SECRET \|\| 'default-secret-change-in-prod'` (no boot-time assertion anywhere — `grep` finds only fallbacks in `jwt.strategy.ts:40`, `auth.service.ts:1159,1163`, `jwt-refresh.strategy.ts:13`). |
| JWT payload (signed) | `auth/auth.service.ts:1143-1169` `generateTokens` | `{ sub, email, role, tenantId?, membershipId? }`. **No permissions, no platform-admin flag, no membership list** in the token. Access 15m / refresh 7d defaults. |
| `req.user` shape | `jwt.strategy.ts:114-129` | `{ id, email, firstName, lastName, role (live role name), roleId, agencyId, agencyIsSystem (= live PlatformAdmin row exists, any level), tenantId: payload.tenantId ?? user.agency.tenantId, membershipId }`. Role and platform-admin status are re-read from DB on every request; **tenantId is trusted from the token**. |
| Legacy login | `auth.controller.ts:37-62` → `auth.service.ts:58-225` → `finalizeLogin` 449-501 | Body typed `LoginDto & {agencyId?, company?}` → reflected as `Object` (confirmed `dist/src/auth/auth.controller.js:118`) → **no DTO validation/whitelist**. `loginDto.tenantId/membershipId` flow into the JWT (see C-1). If `TENANT_LOGIN_REQUIRED=true` it re-routes to `loginV2`. |
| Tenant-aware login | `auth.service.ts:240-345` `loginV2` | Resolves `company` → tenant, requires ACTIVE `TenantMembership` (auto-creates one when `user.agency.tenantId === tenant.id`), stamps tenantId+membershipId. Correct. |
| Tenant switch | `auth.controller.ts:80-88`, `auth.service.ts:1100-1138` | Requires ACTIVE membership in target tenant. Correct. Role is **not** per-tenant (same global role everywhere). |
| Refresh | `auth.controller.ts:110-118`, `auth.service.ts:554-577` | `@Public`; decodes (unverified) for `sub`, then bcrypt-compares with stored hash (OK). **Re-issues tokens without tenantId/membershipId** (see F-3). `JwtRefreshStrategy` is defined but not used by the route. Single refresh-token slot per user (multi-device logout side effect). |
| 2FA | `auth.service.ts:346-447` | Email OTP, 6 digits via `Math.random()` (non-CSPRNG, Low), bcrypt-hashed, 10-min TTL, 5 attempts/challenge. `verifyTwoFactor` → `finalizeLogin(user, …)` **without session** ⇒ tenant = home agency tenant; a loginV2 company choice is lost for 2FA users (functional bug, also explains drift). |

##### 1.2 Authorization / RBAC

| Item | Location | Notes |
|---|---|---|
| Decorators | `common/decorators/require-permission.decorator.ts`, `roles.decorator.ts` (re-exported from `auth/decorators/*`) | `@RequirePermission(...keys)` = ANY-of; `@Roles(...)`. |
| Guard semantics | `auth/guards/roles.guard.ts:26-56` | Pass if no metadata; **role name `'System Admin'` = universal bypass (l.45)**; **`@Roles` match OR permission match (l.47-52)** — i.e. removing `documents:read` from "Recruiter" in the Roles UI does *not* revoke access because `@Roles('Recruiter')` still matches (Medium RBAC finding). Permissions resolved live: role→permissions + `AgencyPermissionOverride` (agency-wide). `MembershipRole`/`MembershipPermissionOverride` tables exist in schema but are **not used** by the guard. |
| Roles | `prisma/schema.prisma:153-169` | `Role.name` globally unique, roles are global (no tenant). |
| Permission catalog | `prisma/sync-permissions.ts` | Global keys per module (`documents:read/create/update/verify/delete`, `workflow:*`, `compliance:*`, `recycle-bin:*`, `reports:*`). `documents:verify` exists but `POST /documents/:id/verify` checks `documents:update`. No tenant-scoped permissions. |
| Platform authority | `saas/prisma/super-user-tenant-filter.ts:30-37` `isPlatformAuthority` | TRUE if `agencyIsSystem` (any PlatformAdmin level SUPPORT/OPERATOR/SUPER, `platform-admin-access.service.ts`) **OR role name `system admin`**. Used for `?tenantId=` overrides. Documents' `isSameTenantAsCaller`/`findByEntity` bypass only on `agencyIsSystem`. SUPER-only checks (`isSuperPlatformAdmin`) for tenant reassignment (`saas/platform-admin/super-tenant-edit.ts`). |
| PlatformAdminGuard | `saas/platform-admin/platform-admin.guard.ts` | Requires `PLATFORM_ADMIN_ENABLED` and JWT claims `pa/paLevel/paMfaAt` — the token never carries these (generateTokens), so this surface is effectively unreachable; platform authority in practice = `agencyIsSystem` / "System Admin" role. |
| Frontend gate | `src/app/hooks/useSuperUserTenantFilter.ts:40-52` | Shows tenant filter when `platformAdmin.level==='SUPER'` OR role `system admin`; default = `activeTenantId` from **cached** `current_user`. |

##### 1.3 Tenancy

| Concept | Location | Behaviour |
|---|---|---|
| Feature flags | `saas/feature-flags/flags.ts:52-69` | **All default `false`** (MULTI_TENANT_ENABLED, TENANT_PRISMA_ENFORCEMENT, RLS_ENFORCEMENT, SIGNED_URLS_ENABLED, TENANT_SWITCHING_ENABLED, PLATFORM_ADMIN_ENABLED, TENANT_SAFE_REPORTS_ENABLED, TENANT_PRISMA_PILOT_ENABLED, TENANT_AWARE_JOBS_ENABLED, TENANT_JOB_FANOUT_ENABLED, …). Production values are **not in the repo** (no deploy env file; `deploy/app-platform` contains only a spec patcher + synthetic testdata) → NOT_YET_VERIFIED. `TENANT_LOGIN_REQUIRED` is a raw env read (`auth.controller.ts:49`), not in the registry. |
| Env safety | `saas/tenancy/env-safety.ts` `classifyRuntimeEnv` | `NODE_ENV=production` ⇒ `UNSAFE_PRODUCTION`. Pilot (`pilot-prisma.accessor.ts:315-327`), multi-tenant middleware (`tenant-context.middleware.ts:41-60,66-79`), tenant-aware notifications (`notifications.service.ts:62-68`) all require SAFE_*. **⇒ In production all of these are inert, independent of flag values.** |
| Current tenant per request | `jwt.strategy.ts:127` + `saas/tenancy/auth-bridge.interceptor.ts:44-62` | `req.user.tenantId` = JWT claim, else home `agency.tenantId`. Interceptor attaches a minimal ALS tenant unconditionally (used for audit-log attribution only). `X-Tenant-Id` header only honoured with MULTI_TENANT_ENABLED + staging (`tenant-resolver.service.ts:59-73`); domain/subdomain resolution also flag-gated. No query-param tenant for normal users. |
| Selected-tenant filter | `super-user-tenant-filter.ts:39-65` | `?tenantId=` honoured only for platform authorities; non-platform value silently ignored. "All Tenants" = no tenantId. |
| Active-tenant predicate | `saas/prisma/active-tenant-where.ts:23-30` | `{tenantId: caller.tenantId}` or `{}` when caller has no tenantId. Used ad hoc (documents list/kpis, some others). |
| Master tenant | — | **No parent/master tenant concept**. `Tenant` (`schema.prisma:2469-2485`) has no parent. `Agency.parentId` (`schema.prisma:~404`) is a reserved, unused column. Cross-tenant visibility comes only from (i) PlatformAdmin / "System Admin" role, (ii) multi-membership + switch, (iii) `EmployeeAgencyAccess` grants (employees only). |
| Agencies vs tenants | `SAAS_AGENCY_TO_TENANT_SPLIT_STRATEGY.md`, `schema.prisma:392-406` | Each customer agency became a Tenant (Agency.id reused as Tenant.id) + Default Agency child. `User.agencyId` is required → every user has a home tenant via `agency.tenantId` (nullable on legacy agencies). |
| Signed URLs | `saas/signed-urls/*` | `SignedUrlService` registered but **never consumed** by any module. Storage writes objects with `ACL: 'public-read'` (`common/storage/storage.service.ts:163`) and API responses include `fileUrl`; `DocumentPreview.tsx:32-39,177,199,205` opens the public URL directly. Local legacy files served unauthenticated via `app.use('/uploads', express.static(...))` (`main.ts:705`). |
| DB-level | — | No RLS policies, no triggers (grep of migrations/src). `PrismaService.onModuleInit` runs `ALTER TABLE ... ADD COLUMN tenantId` at boot (app DB role has DDL rights — Info). |

### B.2 Other security observations

> Source: Phase 0 audit notes `A6-security-tenancy.md` lines 234-243, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.


1. **Tracked env files** (`git ls-files | grep -i env`): `.env` (root; names only: `VITE_API_URL`, `VITE_APP_NAME`, `VITE_RECAPTCHA_SITE_KEY` — public client values) and `backend/.env.example` (template; contains a localhost placeholder DB URL). `backend/.env` exists locally but is git-ignored (`.gitignore:3`). Other `*env*` matches are code/report files, not secrets.
2. Connection strings with embedded passwords appear in tracked docs/scripts, all localhost/placeholder hosts: `SAAS_PHASE2171_FINANCE_MUTATION_ENV_REPORT.md:12,47` (user `tempworks` @127.0.0.1), `backend/Dockerfile:45,53,91` (build-time dummy), `SAAS_PHASE2_REPORTS_STAGING_ROLLOUT_RUNBOOK.md:79`, `backend/scripts/dr/README.md:46` (placeholders). Values not printed. Recommend confirming the finance-report password is not reused anywhere (Info).
3. No secret-looking files (`*.pem`, `*.key`, AWS keys, private keys) tracked.
4. `GET /compliance/generate-alerts` performs writes on GET (CSRF-irrelevant with bearer auth, but cache/prefetch hazard) — Info.
5. `POST /auth/refresh` uses `jwtService.decode` (unverified) only to get `sub`; safe because the bcrypt compare on the stored hash is authoritative — Info. Single stored refresh hash means login on device B logs out device A — functional.
6. Historical docs (`SAAS_QUERY_ISOLATION_AUDIT.md`, `SAAS_PHASE2_DOCUMENTS_*`, `SAAS_PHASE2_WORKFLOW_TENANT_SCOPE.md`) describe pilot-mode guards as isolation; they are accurate for staging but **stale/misleading for production** because the pilot cannot activate under `NODE_ENV=production`.
7. App boots DDL (`prisma.service.ts:89-360`, `ALTER TABLE … ADD COLUMN IF NOT EXISTS`) — DB role has DDL privileges in runtime (least-privilege gap, Info).

### B.3 Documents: data model, candidate mapping, guards, tenant controls

> Source: Phase 0 audit notes `A1-documents-search-nav.md` lines 10-56, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.


##### 0.1 Data model [V]
`backend/prisma/schema.prisma`
- `model Document` (L805-864): `docId String? @unique`, `name`, `documentTypeId`, `entityType EntityType`, `entityId String` (**polymorphic owner, no FK/relation to Employee/Applicant**), `fileUrl`, `mimeType`, `fileSize`, `status DocumentStatus @default(PENDING)`, `issueDate?`, `expiryDate DateTime?` (timestamp, not `@db.Date`), `issuer?`, `documentNumber?`, `notes?`, `rejectionReason?`, `uploadedById`, `verifiedById?`, `renewedFromId?`, `deletedAt?`, `archivedAt?`/`archivedBy?` (manual "No longer valid" archive; there is **no `isArchived` column**), `tenantId String?` (nullable denorm). Indexes: `[entityType, entityId]`, `[status]`, `[documentTypeId]`, `[expiryDate]`, `[tenantId]`, `[tenantId,status]`.
- `enum EntityType` (L131-142): `EMPLOYEE, APPLICANT, APPLICATION, AGENCY, USER, ATTENDANCE`. **No CANDIDATE, no VEHICLE.**
- `enum DocumentStatus` (L49-55): `PENDING, VERIFIED, REJECTED, EXPIRED, EXPIRING_SOON`. Nothing in `backend/src` ever *writes* `EXPIRED`/`EXPIRING_SOON` (grep); expiry is computed from `expiryDate` at read time.
- `enum ApplicantTier { LEAD, CANDIDATE }` (L84-87); `Applicant.tier @default(LEAD)` (L637), `leadNumber`, `candidateNumber` (L670-673).
- `model DocumentType` (L778-803): global catalog (no tenantId), `name @unique`, `isActive`, `translations Json?`.
- `model VehicleDocument` (L2138-2165): **separate table** for vehicle docs (`documentType String`, `expiryDate @db.Date`, `tenantId?`), never shown in Documents & Compliance, never opened in `DocumentPreview`.

##### 0.2 "Candidate" vs "Applicant" mapping [V]
- One table `Applicant`; UI splits by `tier`:
  - UI "Applicants" (sidebar `labelKey: 'applicants'`, `src/app/components/layout/Sidebar.tsx:67`) = route `/dashboard/applicants` → `ApplicantsList.tsx` with fixed `tierFilter='LEAD'` (L180, L218) and `ApplicantProfile.tsx`.
  - UI "Candidates" (`Sidebar.tsx:68`) = route `/dashboard/candidates` → `CandidatesList.tsx` with fixed `tierFilter='CANDIDATE'` (L175, L213) and `CandidateProfile.tsx`.
  - Routes: `src/app/routes.ts:161-171`.
- Documents for both tiers are stored with `Document.entityType = 'APPLICANT'` (`CandidateProfile.tsx:128` → `documentsApi.getByEntity('APPLICANT', id)`).
- On conversion to employee, documents are re-pointed: `backend/src/applicants/applicants.service.ts:1650-1653` (`document.updateMany ... data: { entityType: 'EMPLOYEE', entityId: employee.id }`). So APPLICANT docs belong only to non-converted LEAD or CANDIDATE rows.
- `docId` embeds the owner number at creation time: `backend/src/documents/document-id.service.ts:4-8,68-78` (`APPLICANT → candidateNumber ?? leadNumber`, `EMPLOYEE → employeeNumber`). A doc created while the person was a Lead keeps the `A…` number after promotion/conversion.

##### 0.3 Permissions / guards [V]
- `DocumentsController` (`backend/src/documents/documents.controller.ts:34`) `@UseGuards(JwtAuthGuard, RolesGuard)`.
- `RolesGuard` (`backend/src/auth/guards/roles.guard.ts:26-51`): System Admin always passes; otherwise passes if user role ∈ `@Roles(...)` **OR** user holds any of `@RequirePermission(...)` keys.
- Document endpoints:
  - `GET /documents` L41-47: `@Roles(System Admin, HR Manager, Compliance Officer, Recruiter, Finance, Read Only)` + `documents:read`.
  - `GET /documents/kpis` L57-63: same.
  - `GET /documents/entity/:entityType/:entityId` L65-79: same.
  - `GET /documents/:id` L81-88 and `GET /documents/:id/file` L97-108: `documents:read` OR `attendance:read` (service restricts attendance-only callers to ATTENDANCE docs: `documents.service.ts:175-180`).
  - `PATCH /documents/:id` L235-241: `@Roles(System Admin, HR Manager, Compliance Officer)` + `documents:update`.
  - archive/unarchive L245-262: same as PATCH. `DELETE` L265-271: System Admin + `documents:delete`.
- Dashboard: `GET /reports/dashboard` (`backend/src/reports/reports.controller.ts:34-55`) requires `reports:read` (not `documents:read`).
- Frontend gating: `usePermissions()` (`canEdit('documents')`, `can('documents','read')`) in `DocumentsCompliance.tsx`, `DocumentPreview.tsx`, profiles.

##### 0.4 Tenant controls [V]
- `activeTenantWhere(caller)` (`backend/src/saas/prisma/active-tenant-where.ts:25-30`): `{ tenantId: caller.tenantId }` (strict match on the row's own column) or `{}`.
- `buildSuperUserTenantWhereDirect(caller, requestedTenantId)` (`backend/src/saas/prisma/super-user-tenant-filter.ts:63-71`): only for `isPlatformAuthority` (agencyIsSystem OR role "System Admin", L29-36) → `{ tenantId }`.
- `scope().tenantWhere()` (pilot) returns `{}` unless `TENANT_PRISMA_PILOT_ENABLED` + safe env + ALS tenant (`backend/src/saas/prisma/tenant-pilot-scope.ts` header, L1-30). `TenantPrismaService.client` does **not** rewrite `where` (manifest empty; `tenant-prisma.service.ts:73-84`). So in production the effective tenant predicate is whatever the service builds by hand.
- Frontend `useSuperUserTenantFilter` (`src/app/hooks/useSuperUserTenantFilter.ts:40-85`): for SUPER/System Admin defaults to the active tenant (state is per-page, not persisted); `applyToParams` adds `tenantId` only when non-empty.

##### 0.5 Existing automated checks relevant to this area [V]
- No unit test framework in backend (no jest config, no `*.spec.ts` under `backend/src`); frontend has no test runner either (`package.json` scripts = build/dev + static checks).
- Static regex checks (`/home/user/tempworks_palcert/scripts/*.mjs`): `phase1-check.mjs:117-123` (D&C cells wrap — cosmetic), `document-name-check.mjs`, `document-metadata-check.mjs`, `dashboard-counter-tenant-check.mjs` (only pipeline/approval-rate tenant predicates, **not** document counters), `tenant-filter-check.mjs`/`super-user-check.mjs` (no document search/KPI assertions found by grep).
- DB harnesses (need Postgres, not run): `backend/scripts/saas/phase2/documents-equivalence.ts`, `documents-isolation.ts` (findAll/findOne/findByEntity/getExpiring tenant isolation with `{page,limit}` only — **no search, documentTypeId, status, archived or KPI coverage**), `documents-mutation-*.ts`, `documents-download-*.ts`.
- **Nothing covers: search+filters, owner search, KPI tiles, dashboard expired counter vs list, archived exclusion, navigation context, edit preview.**

### B.4 Documents lifecycle: storage, audit, permissions, migrations

> Source: Phase 0 audit notes `A2-documents-lifecycle.md` lines 10-52, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.


##### 0.1 Data model
- `Document` — `backend/prisma/schema.prisma:805-864` [V]. Polymorphic owner = `entityType` (enum `EntityType`: EMPLOYEE, APPLICANT, APPLICATION, AGENCY, USER, ATTENDANCE — `schema.prisma:131-142`) + `entityId` (no FK; FKs are actively dropped at boot by `PrismaService.dropPolymorphicFkConstraints`, `backend/src/prisma/prisma.service.ts:447-490`). Fields: `fileUrl`, `mimeType`, `fileSize`, `status DocumentStatus`, `verifiedById`, `verifiedAt`, `rejectionReason`, `renewedFromId`, `deletedAt/deletedBy/deletionReason`, `archivedAt/archivedBy`, `tenantId?`.
- `DocumentStatus` enum = PENDING, VERIFIED, REJECTED, EXPIRED, EXPIRING_SOON (`schema.prisma:49-55`) [V]. There is **no** procurement/"requested"/"in progress" concept on documents.
- `DocumentType` — `schema.prisma:778-803` [V]: global catalog (no `tenantId`, `name @unique`), has `required Boolean @default(false)`, `trackExpiry`, `renewalPeriodDays`.
- `DocumentTypePermission` (`schema.prisma:866-883`) — per-role canUpload/canView/canEdit/canDelete/canRenew. `DocumentsService.checkDocTypePermission` (`documents.service.ts:636`) is **never called** anywhere in `backend/src` [V, grep] → matrix is stored but not enforced.
- `EmploymentContract` — `schema.prisma:521-550` [V]; `documentId String?` → relation `ContractDocument` to `Document`; `source` MANUAL|DOCUMENT.
- `EmployeeWorkHistory` + `EmployeeWorkHistoryAttachment` — `schema.prisma:1859-1916` [V]; attachments are a **separate file table** (`fileUrl`, `name`, `mimeType`, `fileSize`, `deletedAt`), not `Document` rows.
- `AuditLog` — `schema.prisma:985-1004` [V]: `action`, `entity`, `entityId`, `changes Json`, `tenantId?`.

##### 0.2 Tenancy reality in production [V]
- The "pilot" tenant scope (`scope().tenantWhere()`) is active only when `TENANT_PRISMA_PILOT_ENABLED=true` **and** env is SAFE_CLONE/SAFE_STAGING (`backend/src/saas/prisma/pilot-prisma.accessor.ts:75-87`, `tenant-pilot-scope.ts:101-120`). In production it returns `{}`.
- Documents read paths compensate with an **entity-based tenant gate** that is independent of the pilot: `isSameTenantAsCaller` (`documents.service.ts:190-196`) used by `findOne` (509-546) and `readDocumentBytes` (553-575); `findByEntity` gate (577-599); `findAll` adds `activeTenantWhere(caller)` (375-397).
- **But every mutation calls `this.findOne(id)` with NO caller**: `update` (990-991), `verify` (1175-1176), `renew` (1298), `archive` (1405-1406), `unarchive` (1422-1423), `remove` (1440-1441). With `caller === undefined`, `assertReadableByCaller` returns early (175-176: `if (!caller) return; // internal call`) and `isSameTenantAsCaller` returns true (191: `if (!caller || ...) return true`). In production the pilot is off, so **the mutation endpoints have no tenant check by document id** [V]. The harness `backend/scripts/saas/phase2/documents-mutation-isolation.ts` case 8 explicitly documents "Pilot OFF: legacy update on tenant B doc still mutates". Relevance: any new un-approve/restore endpoint built on the same pattern would inherit a cross-tenant IDOR. (Exploitability requires a valid JWT with documents:update or one of the built-in roles and a foreign document UUID — [A] UUIDs are not enumerable but are exposed in notifications/links.)
- Recycle bin: `tenantWhereFor()` (`recycle-bin.service.ts:165-168`) and `assertTenantOwnership` (`restore.service.ts:39-47`, `hard-delete.service.ts:33-50`) are pilot-only → in production the recycle bin lists/restores/hard-deletes records of **all tenants** (controller passes no caller: `recycle-bin.controller.ts:37-38, 79, 94`) [V].

##### 0.3 Audit logging [V]
- Documents use `TenantAuditLogService.write` (`backend/src/saas/audit/tenant-audit-log.service.ts:79-102`) — best-effort, swallow errors; tenantId taken from ALS only (null in prod when MULTI_TENANT_ENABLED=false [A per module comment `tenancy.module.ts:11-22`]). Actions written: `UPLOAD`, `UPDATE` (changes = raw DTO, no before-image), `VERIFY_DOCUMENT`/`REJECT_DOCUMENT` (changes = `{status, docId, reason}`, no previous status), `RENEW_DOCUMENT`, `ARCHIVE_DOCUMENT`, `UNARCHIVE_DOCUMENT`, `DELETE`.
- Recycle bin uses `AuditLogService.log` (`backend/src/logs/audit-log.service.ts`) with `RESTORE` / `HARD_DELETE` (`restore.service.ts:464-472`, `hard-delete.service.ts:441-449`).
- Contracts and work history write directly to `legacyPrisma.auditLog.create` (`contracts.service.ts:518-524`, `employee-work-history.service.ts:269-275`).

##### 0.4 Permissions model [V]
- `RolesGuard` (`backend/src/auth/guards/roles.guard.ts`) = OR semantics: System Admin bypass; OR role in `@Roles`; OR any `@RequirePermission` key (live lookup + agency overrides).
- Seeded permission keys: generated CRUD `<module>:read|create|update|delete` for `documents`, `recycle-bin`, etc. plus specials `documents:verify`, `recycle-bin:restore` (`backend/prisma/sync-permissions.ts:24-50`, `seed.ts:45,67`). Backend verify endpoint requires `documents:update`, not `documents:verify`; restore requires `recycle-bin:create`, not `recycle-bin:restore`.
- Frontend `usePermissions` (`src/app/hooks/usePermissions.ts:31-45`): `can(module, action)` = literal `module:action` (System Admin bypass).

##### 0.5 Storage [V]
- `StorageService.uploadFile` (`backend/src/common/storage/storage.service.ts:144-194`): write-once keys `<prefix>/<uuid>.<ext>`; Spaces objects uploaded with `ACL: 'public-read'` and `fileUrl = publicBaseUrl/key`; local driver `/uploads/<key>`.
- `deleteFileByUrlOrKey` (197-211) enqueues into `storage_purge_queue` (deferred delete); `StoragePurgeService` (`storage-purge.service.ts`) purges after grace (default 24h) only if **no text column whose name ILIKE '%url%' in any table** still references the object (107-127) — includes soft-deleted rows. This makes "multiple rows pointing at the same file" safe from premature purge.

##### 0.6 Migration convention [V]
1. Hand-written idempotent SQL in `backend/prisma/migrations/`: flat `*.sql` files (e.g. `add_job_ads_required_documents.sql`, `add-document-enhancements.sql`) and folder-style `saas_phase*/migration.sql` (+ optional `migration.down.sql`, e.g. `saas_phase310_platform_audit_log/`). No `migration_lock.toml` → not Prisma-migrate managed.
2. Per-migration runners `backend/prisma/run-*.ts` (pg `Pool` + `resolvePoolSsl`, `IF NOT EXISTS` / column checks), registered in `backend/package.json` as `db:migrate:*` (e.g. `db:migrate:doc-enhancements`). `run-all-migrations.ts` executes all **top-level** `*.sql` alphabetically.
3. Boot-time self-heal `PrismaService.healAdditiveDrift()` (`backend/src/prisma/prisma.service.ts:88-445`) with `ADD COLUMN IF NOT EXISTS` / `CREATE TABLE IF NOT EXISTS`. **`documents.archivedAt/archivedBy` (369-374) and the whole `employment_contracts` table (333-359) exist only via this heal step — there is no SQL file for them** [V, grep of migrations dir].
4. `schema.prisma` edited by hand; `prisma generate` runs in `build`.
→ A new column/table should ship as: schema.prisma change + idempotent SQL file + `run-*.ts` runner + npm script + (optionally) a `healAdditiveDrift` entry, all additive/nullable.

##### 0.7 Tests [V]
- No `*.spec.ts` exists anywhere in `backend/` (find returned 0). Testing = static Node checks in `/home/user/tempworks_palcert/scripts/*.mjs` (wired as npm scripts in root `package.json:10-36`: `doc:meta-check`, `doc:name-check`, `rbac:check`, `tenant:check`, …) and DB-backed ts-node harnesses in `backend/scripts/saas/phase2/` (`documents-equivalence.ts`, `documents-isolation.ts`, `documents-mutation-equivalence.ts`, `documents-mutation-isolation.ts`, `documents-download-*.ts`, `recycle-bin-equivalence.ts`, `recycle-bin-isolation.ts`). `documents-mutation-isolation.ts:269` also has source-regex meta-assertions on `verify()` tags — **changing `verify()` must keep the `phase221-pilot-scope-precheck` tag or that harness fails**.

### B.5 Documents: additional verified observations

> Source: Phase 0 audit notes `A2-documents-lifecycle.md` lines 387-392, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

- `DocumentTypePermission` matrix not enforced (`checkDocTypePermission` unused).
- Contract/work-history/employee-documents endpoints expose document file URLs under `employees:*` permissions, bypassing `documents:read` and its `assertReadableByCaller` logic (`employees.controller.ts:131-137`, `contracts.service.ts:56-62`).
- `GET /documents/expiring` (`documents.controller.ts:49-55`) passes no caller and `getExpiringDocuments` (`documents.service.ts:1516-1525`) uses only pilot scope → cross-tenant list in prod [V].
- Spaces objects are uploaded `public-read`; frontend downloads use raw `fileUrl` (`EmployeeProfile.tsx` download link, `WorkHistoryTimeline.tsx:326-329`, `DocumentsCompliance.tsx` `getFileUrl(doc.fileUrl)`) rather than the authenticated `/documents/:id/file` proxy.

### B.6 Employees and applicants: cross-cutting findings

> Source: Phase 0 audit notes `A3-employees-applicants.md` lines 10-55, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.


##### X-1 CONFIRMED_BUG (security, HIGH): search overwrites the external-actor scope in `EmployeesService.findAll` [V]
`backend/src/employees/employees.service.ts`
```ts
109  if (this.isExternalActor(actor)) {
...
120    where.OR = [
121      { agencyId: actor!.agencyId! },
122      ...(allowedIds.length > 0 ? [{ id: { in: allowedIds } }] : []),
123    ];
124  }
125  if (search) {
126    where.OR = [                                   // <-- REPLACES the agency/grant scope
127      { firstName: { contains: search, mode: 'insensitive' } },
128      { lastName:  { contains: search, mode: 'insensitive' } },
129      { email:     { contains: search, mode: 'insensitive' } },
130      { licenseNumber: { contains: search, mode: 'insensitive' } },
131    ];
132  }
...
142  if (driversOnly) {
145    where.OR = [ ...(where.OR ?? []), { licenseNumber: { not: null } }, { licenseCategory: { not: null } }, { jobTypeId: { not: null } } ];
```
- For an "external actor" (any user with `agencyId` who is not a PlatformAdmin — `isExternalActor`, lines 89-91; this is every normal tenant user since `agencyIsSystem` = PlatformAdmin row, `backend/src/auth/strategies/jwt.strategy.ts:101-122`) the row-level restriction lives only in `where.OR`. Any non-empty `search` replaces it.
- `where` otherwise only has `deletedAt: null` + `this.scope().tenantWhere()`; `tenantWhere()` returns `{}` unless `TENANT_PRISMA_PILOT_ENABLED=true` **and** env is SAFE_CLONE/SAFE_STAGING (`backend/src/saas/prisma/pilot-prisma.accessor.ts:75-93`, `tenant-pilot-scope.ts:101-118`). In production the pilot is off by design ("production can never accidentally route through TenantPrisma", accessor lines 18-19) → **a tenant user who types any search term gets matching employees of all agencies and all tenants** (cross-tenant PII leak: name, email, phone, address, DOB are returned by `findMany` with no `select`).
- `driversOnly` also ORs `licenseNumber not null` etc. into the external scope → widens visibility to every licensed employee (API-only; the frontend never sends `driversOnly` to `/employees` — grep shows it is only used for `/attendance/employees`). Additionally `driversOnly` is not transformed (see X-2) so `?driversOnly=false` is the truthy string `"false"`.
- Contrast: `ApplicantsService.findAll` (`backend/src/applicants/applicants.service.ts:350-352`) uses `where.agencyId = actor.agencyId` (AND semantics), so search there does NOT break the scope **[V]**.
- Existing harness `backend/scripts/saas/phase2/employees-isolation.ts` / `employees-equivalence.ts` test "search B under tenant A" only with the pilot TenantContext attached (pilot ON), so they cannot catch this **[V: lines 7, 164-176 of equivalence]**.
- This must be fixed as part of TW-014 (same code block). Fix = push search/driversOnly predicates into `where.AND` instead of assigning `where.OR`.

##### X-2 Employees list query is NOT validated by class-validator [V]
- `employees.controller.ts:31-36` — `findAll(@Query() query: PaginationDto & { agencyId?; status?; nationality?; tenantId? }, ...)`. A TS intersection type emits `Object` as `design:paramtypes`, and Nest's `ValidationPipe` (`backend/src/main.ts:687-693`, `whitelist:true, transform:true`) skips validation/transformation for `Object` metatypes. Therefore `status`, `page`, `limit`, `sortBy`, `driversOnly` arrive as raw strings and unvalidated **[V for code; Nest internals = well-known behaviour, A]**.
- `backend/src/employees/dto/employee-filter.dto.ts` (`EmployeeFilterDto`, `@IsEnum(EmployeeStatusEnum) status`) exists but is **unused** (grep: no import anywhere) **[V]**. It also lacks `tenantId` and `jobTypeId`, so swapping it in naively would whitelist-strip `tenantId` (breaking the SUPER tenant filter).
- `PATCH /employees/:id/status` takes `@Body('status') status: string` (controller line ~211-215) with no enum check; invalid values reach Prisma → generic 500 (`AllExceptionsFilter`, `main.ts:613-619`, non-HttpException → 500) **[V]**.
- `sortBy` is passed straight into `orderBy: { [sortBy]: sortOrder }` (service line ~156) → arbitrary field → 500 (out of scope, noted).

##### X-3 Pre-existing failing static check [V]
`node scripts/tenant-filter-check.mjs` currently exits 1: `✗ backend/src/saas/prisma/super-user-tenant-filter.ts: helper missing or not gated on agencyIsSystem` — the script greps for `agencyIsSystem !== true` but the helper now uses `caller.agencyIsSystem === true` inside `isPlatformAuthority` (lines 30-37). Baseline is red before any TW change; whoever touches TW-010 should fix the check (not the helper) so CI signal is meaningful.
`node scripts/candidate-conversion-check.mjs` and `node scripts/super-user-check.mjs` pass.

##### X-4 "Platform authority" includes any user whose role name is `System Admin` [V]
`super-user-tenant-filter.ts:30-37` — `isPlatformAuthority` returns true for `agencyIsSystem === true` **or** `role === 'system admin'`. Frontend mirrors this (`src/app/hooks/useSuperUserTenantFilter.ts:40-44`). A tenant-level System Admin can therefore send `tenantId=<any tenant>` (only existence is checked, `assertRequestedTenantExists`, lines 74-90; no membership check). For employees this only *narrows* (AND) on top of the external-actor scope, so on its own it is not a leak, but combined with X-1 (search) or a System Admin without `agencyId` (not external → no scope at all) it is **[A: depends on data — whether tenant System Admins exist without agencyId]**. `GET /tenants` is PlatformAdmin-only (`backend/src/tenants/platform-tenant.guard.ts:30-46`) so a tenant System Admin's dropdown falls back to `currentUser.memberships` (hook lines 53-67, `loadError=true`).

### B.7 Workflow, pipeline and profile notes: module map

> Source: Phase 0 audit notes `A4-workflow-notes.md` lines 10-38, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.


There are two backend modules whose names collide. Both classes are named `WorkflowService` / `WorkflowController`.

| Module | Route prefix | Domain | Models |
|---|---|---|---|
| `backend/src/workflow/*` (legacy, "Employee Workflow") | `/workflow` | Global onboarding stage catalog for **employees** + Work Permits + Visas | `StageTemplate` (global, no tenantId), `EmployeeStage` (no tenantId), `WorkPermit`, `Visa` |
| `backend/src/pipeline/*` (current "Workflows" recruitment pipeline) | `/workflows` | Workflow **templates/config** (Workflow, WorkflowStage, stage users, required docs, access list) **and execution** (candidate assignment, stage progress, approvals, stage notes, flags) | `Workflow` (tenantId nullable, Phase 2.63), `WorkflowStage`, `WorkflowStageUser`, `WorkflowStageRequiredDoc`, `WorkflowAccessUser`, `CandidateWorkflowAssignment` (tenantId), `CandidateStageProgress`, `CandidateStageApproval`, `CandidateStageNote`, `EmployeeWorkflowAssignment` (tenantId), `EmployeeStageApproval` |
| `backend/src/profile-notes/*` | `/profile-notes` | Multi-note timeline on Employee / Applicant / Candidate | `ProfileNote` (tenantId), `ProfileNoteAttachment` |

So: **configuration and execution are both in `pipeline`**; `workflow` is the legacy employee onboarding catalog + permits/visas. The sidebar only links `/dashboard/workflows` (`src/app/components/layout/Sidebar.tsx:81`); the legacy `/dashboard/workflow/*` routes are still registered (`src/app/routes.ts:189-195`) and their backend endpoints are live.

Frontend:
- `src/app/pages/pipelines/WorkflowsPage.tsx` — workflow list (`/dashboard/workflows`), SUPER tenant filter.
- `src/app/pages/pipelines/WorkflowBoardPage.tsx` — workflow "board" (`/dashboard/workflows/:id`) = most likely the "main workflow page" [A].
- `src/app/pages/pipelines/WorkflowStageDetailsPage.tsx` — per-stage roster (`/dashboard/workflows/stage/:stageId`), approve / quick-note / flag.
- `src/app/pages/pipelines/WorkflowSettingsPage.tsx` — stage configuration.
- `src/app/pages/applicants/ApplicantProfile.tsx` & `CandidateProfile.tsx` — workflow tab (advance / approve) + notes tab.
- `src/app/components/profile-notes/ProfileNotesList.tsx` — ProfileNote UI.
- `src/app/services/api.ts:1643-1784` — `workflowApi`; `:830-880` — `employeeWorkflowApi` (legacy).

Tenant-scoping primitives:
- `backend/src/saas/prisma/tenant-pilot-scope.ts:101-120` `getPilotScope()` — `tenantWhere()`/`tenantData()` return `{}` unless `TENANT_PRISMA_PILOT_ENABLED=true` **and** env classifies SAFE_CLONE/SAFE_STAGING (`pilot-prisma.accessor.ts:75-93`). Default flag is false (`backend/reports/saas/phase2/*.json` show `TENANT_PRISMA_PILOT_ENABLED=false`) and a production DB host classifies `UNSAFE_PRODUCTION` (`saas/tenancy/env-safety.ts:64-68`). **Therefore in production every `scope().tenantWhere()` is `{}`** [V for code path; production env values A].
- `backend/src/saas/prisma/active-tenant-where.ts:25-30` `activeTenantWhere(caller)` — the "pilot-off" fallback filter; **not used anywhere in pipeline/workflow** [V].
- `backend/src/saas/prisma/super-user-tenant-filter.ts:60-95` — SUPER/System Admin override; returns `null` for normal tenant users [V].
- Global guards: `JwtAuthGuard` + `RolesGuard` are APP_GUARDs (`auth/auth.module.ts:28-29`). `RolesGuard` (`auth/guards/roles.guard.ts:35-54`) returns `true` when a handler has no `@Roles`/`@RequirePermission`; `System Admin` always passes; otherwise role-in-list **OR** permission [V].

### B.8 Workflow and notes: dependency summary

> Source: Phase 0 audit notes `A4-workflow-notes.md` lines 279-283, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.

- TW-024 is a prerequisite for TW-015/016/017 (all read/mutate through the leaking endpoints).
- TW-017 (single note store / owner key) is a prerequisite for TW-018 (conversion re-link) and TW-019 (reminder FK).
- TW-020 depends on TW-019 (reminders) and must be added to the TW-018 conversion re-link list.

### B.9 Notification engine architecture

> Source: Phase 0 audit notes `A5-notifications.md` lines 10-85, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.


##### 1.1 Components

| Component | File | Mechanism | Schedule / TZ | Tenant scoping (prod default flags) |
|---|---|---|---|---|
| Notification scan scheduler | `src/notifications/notifications-scheduler.service.ts:59-75` | `setInterval` (NOT `@Cron`) + one run in `onModuleInit` | Every 6h **relative to process boot** (`sixHoursInMs`, L61/L72) + once on every boot (L64). Not wall-clock aligned, no TZ at all. [V] | Legacy `runAllChecks()` (cross-tenant) unless `TENANT_AWARE_JOBS_ENABLED && TENANT_JOB_FANOUT_ENABLED && staging` (L53-58). All flags default `false` (`src/saas/feature-flags/flags.ts:64-69`). [V] |
| Scan bodies | `src/notifications/notifications.service.ts` `runAllChecks` L1300-1333 | Sequential: `checkExpiringCompliance` (vehicles) L950, `checkServiceDue` L1056, `checkScheduledMaintenance` L1216, `checkOverdue` L1146, `checkDocumentExpiry` L1879, `checkPipelineDeadlines` L2044, `checkEmployeeContracts` L2207 | — | `narrowingTenantId()` L89-92 returns `null` in prod → no tenant narrowing; notifications created with `tenantId` NULL (spread `...(tid ? {tenantId: tid} : {})`). [V] |
| Tenant-aware path (staging only) | `notifications.service.ts:1345-1439` | `TenantJobFanoutPlanner` + `runForTenantBatch` (concurrency 4, 60s per tenant) | — | `src/saas/jobs/tenant-job-context.ts:86-92` throws `MissingSafeEnvError` outside SAFE_CLONE/SAFE_STAGING. [V] |
| Document digest cron | `src/notifications/document-digest.cron.ts` | Dynamic `CronJob.from` registered in `SchedulerRegistry` (L199-221) | Cron `"${minute} ${hour} * * *"` (L201), default `0 8 * * *` `Europe/Bratislava` (env `DOCUMENT_DIGEST_HOUR/MINUTE/TZ`, L79-88). Persisted in `system_settings` key `system.documentDigestSchedule` (L111, upsert L182-193). **Runs 7 days/week.** [V] | Single global schedule (SystemSetting has no tenantId). Live document scan across ALL tenants (L363-382), filtered per recipient by `user.agency.tenantId`; System Admin with no tenant sees all tenants (L266-275). [V] |
| Birthday cron | `src/notifications/birthday-notification.cron.ts` | `@Cron` | `'0 9 * * *'` (env `BIRTHDAY_REMINDER_CRON`), `timeZone: 'Europe/Bratislava'` (L23, L50). 7-day lookahead (L24). **Runs 7 days/week.** [V] | Iterates all employees; per-employee tenant = `employee.tenantId ?? agency.tenantId` (L101-103); recipients limited to same tenant (L117-127). Writes `prisma.notification.create` **directly** (L156-171) — bypasses `userWantsChannel`, `filterByEventPermission`, and email outbox (in-app only). [V] |
| Compliance alert cron | `src/compliance/compliance.cron.ts:38-39,54` → `compliance.scheduler.ts:136` → `compliance.service.ts:448 dispatchComplianceAlertGenerationForTenants` | `@Cron` | `COMPLIANCE_ALERT_SCHEDULER_CRON` default `'0 */6 * * *'`, **no `timeZone` option → process TZ** [V]; Dockerfile sets no `TZ` (`Dockerfile:74-76`) so process TZ is the image default (UTC) [A]. | Gated: `COMPLIANCE_ALERT_SCHEDULER_ENABLED` (default false) + fan-out flags + pilot → effectively **OFF in production** [V flags; A deploy env]. Creates `ComplianceAlert` rows; optional notify (`COMPLIANCE_NOTIFY_ON_ALERT`, default false) via `notifyUsersByRoles` event `'compliance.alert.generated'` (compliance.service.ts:396-412) — not a registered `NOTIF_EVENTS` key [V]. |
| Contract status cron | `src/contracts/contract-status.cron.ts:22-23,35` | `@Cron` + boot run | `'20 0 * * *'`, `timeZone: CONTRACT_STATUS_TZ \|\| 'Europe/Bratislava'` | Status sweep only — `contracts.service.ts` contains no notification calls (grep "notif" → 0 hits). Not a notification producer. [V] |
| Email outbox worker | `src/notifications/notification-email-worker.service.ts` | `setInterval` 60s (`TICK_MS` L47) + boot drain; batch 50 (L43); max 3 attempts (L45) | No time-of-day / day-of-week logic. Claim query `WHERE status='PENDING' AND attemptCount < 3 ORDER BY createdAt LIMIT 50 FOR UPDATE SKIP LOCKED` (L107-125). **No `notBefore`/`scheduledAt` column.** [V] | No tenant filter; `tenantId` column exists but is NULL in prod legacy path. |
| Outbox table | `src/prisma/prisma.service.ts:233-259` (raw DDL via `healAdditiveDrift`, NOT in `schema.prisma`) | Columns: id, tenantId, userId, email, name, eventType, title, message, locale, relatedEntity, relatedEntityId, params JSONB, status, attemptCount, lastAttemptAt, lastError, sentAt, createdAt. Indexes `(status, createdAt)`, `(tenantId)`. Statuses used: PENDING, SENDING, SENT, FAILED, CANCELLED, SKIPPED_DIGEST. [V] | — |
| Email transport | `src/email/email.service.ts:196-240` `sendMail` | Direct HTTPS POST to Resend | — | **Always resolves**, even on non-2xx and network error (L231-239). [V] |
| Version watcher | `src/notifications/version-watcher.service.ts` | Boot-time, `notifyAllUsers` SYSTEM_VERSION_UPDATED | — | — |
| Admin controller | `src/notifications/notifications-admin.controller.ts` | `@Roles('System Admin')` on all endpoints: digest send-me/send-all/schedule (L56-110), role-defaults (L113-140), maintenance/audit/bulk/version broadcasts (L142-262) | — | `RolesGuard` checks only role name (`src/auth/guards/roles.guard.ts`: `if (user.role === 'System Admin') return true`). Any tenant-bound System Admin passes the "SUPER" gate and can change the **global** digest schedule. [V guard; A that tenant-bound System Admins exist in prod — the digest code at L266-275 explicitly handles a System Admin with `homeTenant`, so the data model allows it.] |

Other schedulers in repo that are not notifications: `storage-purge.service.ts:44` (`*/10 * * * *`), `backup-schedule.service.ts`, `backup.service.ts:213`.

##### 1.2 Producers (event-driven, real-time) [V]
Callers of `notifyUploaderAndRoles / notifyUsersByRoles / notifyUsers / notifyAllUsers`: `documents.service.ts` (5: expiry-at-upload L926, uploaded L960, approved L1228, rejected L1248, renewed L1376), `finance.service.ts` (7), `audit-log.service.ts` (1), `users.service.ts` (1), `settings.service.ts` (1), `version-watcher.service.ts` (1), admin controller (3), `compliance.service.ts` (1). These fire synchronously on user actions at any time of day / day of week.

##### 1.3 Channels [V]
- **In-app**: `notifications` table (`prisma/schema.prisma:931-972`), `channel` default `in_app`, plus raw-SQL-added `priority`, `digestedAt` (`prisma.service.ts:283-299`).
- **Email (per-row)**: `enqueueEmail` (`notifications.service.ts:860-927`) inserts PENDING outbox row if `userWantsChannel(...,'email')` and event is not `digestOnly`. Worker drains.
- **Email (digest)**: `DocumentDigestCron.runOnce` → `EmailService.sendDocumentDigestEmail` directly (not via outbox).
- **Transactional/security email**: `EmailService` direct calls, never through outbox, never through preferences:
  - `auth.service.ts:124` account locked, `:193,:437` 2FA code, `:627,:975` password changed, `:789` welcome, `:848,:897` password reset, `:1015` activation; `users.service.ts:449` activation (invite); `applicants.service.ts:504,:784` application confirmation (applicant-facing).
- **SMS**: forced false everywhere (`resolveEffectiveMatrix` L740).

##### 1.4 Preferences [V]
- Per-user matrix: `notification_preferences.preferences` JSONB (raw-SQL column, `prisma.service.ts:223-224`), model `NotificationPreference` (`schema.prisma:2406-2421`) — **no tenantId**, legacy fields `complianceDaysBefore` (default 30, used only for vehicle checks L966, L1231), `serviceKmBefore`, `enableEmail/InAppNotifications`.
- Per-role defaults: `roles.notificationDefaults` JSONB (`prisma.service.ts:268-269`). Roles are global.
- Resolution user → role → registry default per cell (`notifications.service.ts:723-746`).
- Registry: `src/notifications/notification-events.ts` `NOTIF_EVENT_META` — `requiredPermission`, defaults, `digestOnly` (true for DOCUMENT_EXPIRING_SOON, DOCUMENT_EXPIRED, DOCUMENT_REJECTED). No "transactional/critical/bypassQuietHours" attribute exists.
- On preference save, PENDING outbox rows for now-disabled events are set `CANCELLED` (`notifications.service.ts:620-644`); worker re-checks preference at dispatch (`notification-email-worker.service.ts:161-168`). **This is the existing "cancel pending delivery" pattern to reuse.**
- Unused: `User.notificationPrefs Json?` and `User.timeZone String? @default("UTC")` (`schema.prisma:237-238`) are persisted by `users.service.ts:619-620` but never read by any scheduler. [V]

##### 1.5 Dedup mechanisms [V]
1. **Phase 2.45 helper** `createInAppWithDedup` (`notifications.service.ts:1485-1511`): only when `NOTIFICATION_DEDUP_ENABLED` (default false) AND `tid` non-null (tenant-aware staging only) → **inactive in production**.
2. **Per-scan tier probes** (raw SQL on `notifications`): `wasExpiryTierNotified` L1807-1831, `wasExpiredNotified` L1835-1857, `wasPipelineDeadlineNotified` ~L2005, `wasContractTierNotified` L2154-2179, `wasContractEndedNotified` L2182-2205. Keyed by `relatedEntityId` + `eventType` + `params->>'tierDays'` + optional `tenantId`.
3. Vehicle checks: `findFirst` within 24h unread (e.g. L1007-1016).
4. Birthday: `(userId, eventType, relatedEntityId=employeeId, relatedEntity='Birthday-YYYY')` (L140-151).
5. Compliance alerts: open/acknowledged alert per `documentId` (`compliance.service.ts:273-275`).
6. Digest: no persisted dedup; it is a stateless live scan. The class docblock (`document-digest.cron.ts:1-38`) claims it stamps `digestedAt` — **stale; the code never writes `digestedAt`** (grep: only DDL in prisma.service.ts). [V]
7. Outbox: no unique key; "dedup" is upstream only (comment L28-31).

##### 1.6 Settings infrastructure [V]
- `SystemSetting` (`schema.prisma:1035-1048`): global key/value, `category`, no tenantId. Used by digest schedule, branding, vehicle lists, system info.
- `Tenant.branding Json?` (`schema.prisma:2476`): the only per-tenant settings overlay (`settings.service.ts:112-160`).
- `DocumentType.renewalPeriodDays Int?` + `trackExpiry Boolean @default(true)` (`schema.prisma:787-788`): global (no tenantId; `name @unique`). Edited in `src/app/pages/settings/DocumentTypeEdit.tsx:65-93` / `DocumentTypeNew.tsx:72-73` ("expiryWarningDays"). `PATCH /settings/document-types/:id` guarded by `@Roles('System Admin','HR Manager') @RequirePermission('settings:update')` (`settings.controller.ts:238-245`) — OR semantics in RolesGuard.
- `NotificationRule` (`schema.prisma:1050-1066`, `daysBeforeExpiry`, `channels`, `recipientRoles`): CRUD exists (`settings.controller.ts:364-397`, `settings.service.ts:791-830`, `api.ts:1299-1305`) but **no engine consumes it** (only refs: settings + recycle-bin cleanup) and the frontend page `src/app/pages/settings/NotificationRules.tsx` is a 12-line redirect to `/dashboard/notifications/settings`. Dead model. No tenantId. [V]

##### 1.7 Transactional/security vs operational classification (as implemented) [V]
| Class | Events | Path | Prefs apply? |
|---|---|---|---|
| Transactional / security | password reset, 2FA code, password changed, account locked, activation/invite, welcome, password-expired template (no caller found), application confirmation | `EmailService` direct, synchronous | No |
| Operational scheduled | DOCUMENT_EXPIRING_SOON/EXPIRED (scan + upload), EMPLOYEE_CONTRACT_EXPIRING/ENDED, PIPELINE_DEADLINE_NEAR, vehicle checks, EMPLOYEE_BIRTHDAY_REMINDER, document digest, compliance alerts | crons/intervals | Yes (except birthday which bypasses) |
| Operational event-driven | DOCUMENT_UPLOADED/APPROVED/REJECTED/RENEWED, FINANCIAL_*, APPLICANT_*, EMPLOYEE_*, PIPELINE_* | user action → in-app + outbox | Yes |
| Admin broadcast | SYSTEM_MAINTENANCE, SYSTEM_AUDIT_ALERT, SYSTEM_BULK_JOB_RESULT, SYSTEM_VERSION_UPDATED | admin controller / boot | Yes |

##### 1.8 Adjacent defects discovered while mapping (not the three requirements, but they affect them)
- **AD-1 CONFIRMED_BUG — document-expiry dedup never matches.** `checkDocumentExpiry` passes `relatedEntityId = doc.entityId` (the PERSON id) to `notifyUploaderAndRoles` (`notifications.service.ts:1922` and `:1959`), so stored rows have `relatedEntityId = personId`. The dedup probes query `WHERE "relatedEntityId" = $1` with `$1 = doc.id` (`:1816` called from `:1914` and `:1951` with `doc.id`). The probe can never find the row → every 6h tick (and every process boot) re-emits DOCUMENT_EXPIRING_SOON (smallest tier) / DOCUMENT_EXPIRED in-app for every document in the 60-day window and every expired, non-archived, non-rejected document, to every recipient. Phase 2.45 dedup is off in prod. The in-code comments at `:1932-1935` and `documents.service.ts:938-942` document that the PERSON id was chosen deliberately for the digest, i.e. the probes were not updated. Email is not duplicated (digestOnly), in-app is.
  Secondary tenant mismatch: probes add `AND ("tenantId" = $3)` with `$3 = doc.tenantId`, while legacy writes leave `notifications.tenantId` NULL → once `documents.tenantId` is backfilled the probe would still miss even after fixing the id. Same tenant-mismatch pattern applies to `wasContractTierNotified/wasContractEndedNotified` (`:2168`, `:2193`) when `employees.tenantId` is non-null [V code; data-dependent, A].
- **AD-2 CONFIRMED_BUG — outbox retries are dead.** `EmailService.sendMail` resolves on HTTP error and network error (`email.service.ts:231-239`), so the worker's catch branch (`notification-email-worker.service.ts:194-205`) never runs on provider failure; rows are marked SENT. A deferred-send design must not rely on worker retry semantics.
- **AD-3 — rows stuck in SENDING** after a crash are never reclaimed (claim only selects PENDING, L109). [V]
- **AD-4 — birthday cron bypasses preferences/permission gates** (direct `notification.create`, L156). [V]
- **AD-5 — `trackExpiry=false` on a DocumentType is ignored** by all four expiry paths (`checkDocumentExpiry` L1891-1897, digest L368-379, `generateAlerts` L257-262, upload L903-912). Only reports read it. [V]
- **AD-6 — `checkDocumentExpiry` ignores `renewalPeriodDays`** while `generateAlerts` and upload-time emission honor it → three different windows today: scan tiers 60/30/14/7 (L1793), digest 60 (L63), compliance alert per-type `renewalPeriodDays ?? 30`. [V]
- **AD-7 — tenant System Admins can edit global settings** (digest schedule, document types) because `RolesGuard` short-circuits on role name. [V guard]
- **AD-8 — `updatePreferences` passes arbitrary non-matrix keys to `notificationPreference.update({ data: modelFields })`** (`notifications.service.ts:606-611`): mass-assignment surface on a per-user row (e.g. `userId`). [V code; impact not tested]

### B.10 Audit logging, localization, test infrastructure and migration convention

> Source: Phase 0 audit notes `A7-attendance-audit-i18n-tests.md` lines 228-375, inspected commit `63527e88f8b4b93c02cddeb78912b69be2028526`.


##### 2a. Audit logging

**Models**
- `AuditLog` (`backend/prisma/schema.prisma:985-1006`): `id, userId?, userEmail?, action, entity, entityId, changes Json?, ipAddress?, userAgent?, createdAt, deletedAt?, deletedBy?, deletionReason?, tenantId?`. Indexes `[tenantId]`, `[tenantId, createdAt]`. Soft-delete columns. No FK on tenantId.
- `PlatformAuditLog` (`schema.prisma:2555-2569`): BigInt id, `actorId, tenantId?, action, reason, target Json?, ip, userAgent`. Used for platform-admin actions (migration `saas_phase310_platform_audit_log`).
- There is no separate "ActivityLog" model.

**Writers (the helpers to reuse)**
1. **`TenantAuditLogService.write(input)`**: `backend/src/saas/audit/tenant-audit-log.service.ts:79-104`. Module `TenantAuditLogModule` (`saas/audit/tenant-audit-log.module.ts`), exported through `saas/audit/index.ts`. Input: `{userId, userEmail?, action, entity, entityId, changes?, ipAddress?, userAgent?, tenantId?}`. tenantId resolution: explicit argument, then ALS `TenantContext`, then null. **Never throws** (warn and swallow). Used by attendance, finance, applicants, agencies, compliance, documents, pipeline, workflow, and logs.
   **This is the recommended helper for new attendance and finance code.** Both services already wrap it in a private `auditLog(userId, action, entityId, changes)` with a fixed `entity` (`attendance.service.ts:1889-1903` entity `'AttendanceRecord'`; `finance.service.ts:1232-1247` entity `'FinancialRecord'`).
2. **`AuditLogService.log(data)`** (legacy, `@Global` through `LogsModule`): `backend/src/logs/audit-log.service.ts:46+`, exported by `logs/logs.module.ts:12-17`. Same shape. The same tenant fallback applies, except that an explicit `tenantId: null` keeps the row NULL. It also broadcasts a notification for actions listed in env `AUDIT_CRITICAL_ACTIONS` (`:36-43,69`). About 20 importers use it (e.g. `settings.service.ts` for transaction types).
- ALS tenant attribution on HTTP requests comes from `TenantContextAuthBridgeInterceptor` (`backend/src/saas/tenancy/auth-bridge.interceptor.ts:36-60`), which attaches `{id: req.user.tenantId}` unconditionally. The JWT `tenantId` comes from `auth/strategies/jwt.strategy.ts:127`.
- Audit writes are **not transactional** with the business write.

**Readers and API**
- `GET /logs`, `GET /logs/stats`: roles System Admin, HR Manager, Compliance Officer, Recruiter, Finance, Read Only, plus `logs:read` (`backend/src/logs/logs.controller.ts:18-56`). Actor and tenant scoping is in `logs.service.ts:115-240`.
- `DELETE /logs` (bulk soft-delete) and `DELETE /logs/:id`: System Admin plus `logs:delete` (`logs.controller.ts:58-83`). **`clearLogs` (`logs.service.ts:242-253`) and `deleteOne` (`:255-260`) apply no tenant filter.** A tenant-level System Admin can soft-delete audit rows of all tenants. This is an auditability risk worth flagging.
- `/admin/tenant-audit` (list, stats, retention-preview, export.csv, `:id`): System Admin and Compliance Officer (`logs/tenant-audit.controller.ts:31-206`), rate-limited by `logs/audit-log-rate-limiter.service.ts`.
- Per-record history: `FinanceService.getHistory` (`finance.service.ts:324-358`) reads `auditLog` by `entity='FinancialRecord', entityId`.

**Retention**
- Preview: `TenantAuditLogService.previewRetention` (`tenant-audit-log.service.ts:172+`). Env `AUDIT_LOG_RETENTION_ENABLED` (default off) and `AUDIT_LOG_RETENTION_DAYS` (default 365).
- Enforcement is **script-only, with no cron**:
  - `backend/scripts/saas/phase2/audit-log-retention-enforce.ts` (soft-delete; gates `AUDIT_LOG_RETENTION_ENABLED` + `AUDIT_LOG_RETENTION_APPLY` + SAFE env; scope `AUDIT_LOG_RETENTION_SCOPE` = tenant / null-tenant / all).
  - `audit-log-hard-delete.ts` (hard delete after a grace window).
  - Runbooks: `AUDIT_LOG_RETENTION_RUNBOOK.md` → `docs/runbooks/audit-retention-rollout.md`.
  - None of the `@Cron` jobs in `src/` touch audit logs.

##### 2b. Localization

**Frontend** (`src/i18n/`)
- `config.ts`: `SUPPORTED_LOCALES = ['en','sk','de','ru','ar','tr']`, `RTL_LOCALES = ['ar']`, `FALLBACK_LOCALE = 'en'`, `DEFAULT_NS = 'common'`, `NAMESPACES = ['common','nav','auth','public','enums','errors','dashboard','ui','pages']`. There is also a dev-only `pseudo` locale.
- `index.ts`: i18next with English bundled statically and other locales lazy-loaded through a custom backend. Pseudo is generated in memory from English.
- `LanguageContext.tsx:23-27` sets `<html lang>` and `<html dir>` (RTL for `ar`). RTL in components relies on logical utility classes (`me-`, `ms-`, as seen in AttendanceSheet).
- Helpers:
  - `apiError.ts`: maps a backend `{code, params}` to `errors.<group lower>.<KEY>`, with English `message` as the fallback.
  - `useValidationErrors.ts`: field-level errors.
  - `enumLabel.ts`: enum → `enums.<enum>.<VALUE>`, e.g. `enums.attendanceStatus`.
  - `formatters.ts`, `LanguageSwitcher.tsx`.
  - `README.md` is the translator guide.
- Catalogs: `src/i18n/locales/<en|sk|de|ru|ar|tr>/<ns>.json`. English is the source of truth. `pages.json` has `attendance.{toast,list,sheet,tab,resetMonth}` and `finance.{page,dashboard,tab,list}`. `errors.json` groups: banner, generic, auth, user, applicant, document, workflow, employee, agency, validation, job_ad. **There is no attendance or finance group.**
- Stray `src/i18n/locales/pseudo/{nav,pages}.json` files make `i18n:check-keys` treat pseudo as a real locale (see 2c).

**Backend**
- `backend/src/common/i18n/`:
  - `server-translate.ts` (`tServer(key, params, ns, locale)`, `resolveAcceptLanguage`). Namespaces are only `notifications` and `exports`. Catalogs: `locales/<6 locales>/{notifications,exports}.json`.
  - `i18n.service.ts`, `i18n.module.ts` (@Global).
  - `date-format.ts`.
  - `i18n-exception.filter.ts`: the global filter (`main.ts:680`). It emits `{statusCode, code, message, params?, fields?}`. Uncoded exceptions get a code derived from the HTTP status. Prisma P2002 maps to `GENERIC.UNIQUE_VIOLATION`.
- Error codes:
  - `backend/src/common/errors/error-codes.ts` (registry of `<GROUP>.<KEY>`; groups GENERIC, AUTH, USER, APPLICANT, DOCUMENT, WORKFLOW, VALIDATION, …).
  - `app-exception.ts` (`AppException`, `BadRequestAppException`, …).
  - `validation-exception.factory.ts` (ValidationPipe `exceptionFactory`, per-field codes).
- **Adding a new error code:**
  1. Add it to `error-codes.ts` (e.g. `FINANCE: { BULK_LIMIT: 'FINANCE.BULK_LIMIT' }`).
  2. Throw `new BadRequestAppException(ErrorCodes.FINANCE.BULK_LIMIT, 'English msg', params)`, or `new BadRequestException({code, message, params})` as attendance does.
  3. Add `errors.finance.BULK_LIMIT` to `src/i18n/locales/en/errors.json` and to sk/de/ru/ar/tr. The group key is lower-cased by `apiError`.
  4. Run `npm run i18n:check-keys`. Note that **no script verifies that a backend code exists in `errors.json`**.
- **Adding a new UI string:**
  1. Add the key in `src/i18n/locales/en/<ns>.json`, typically `pages.json` under `attendance.*` or `finance.*`, then add it to all 5 other locales.
  2. Use `useTranslation('<ns>')` and `t('…')`.
  3. Run `npm run i18n:check-keys` and `npm run i18n:check-literals`.
- **Adding a server-rendered string** (export or notification): add it to `backend/src/common/i18n/locales/<6>/{exports|notifications}.json`, then run `npm run i18n:check-backend`.
- Scripts (root `package.json`): `i18n:check-keys` (locale parity, exit 1 on drift), `i18n:check-literals` (JSX literal heuristic, exit 0 unless `STRICT=1`), `i18n:check-backend` (backend catalog parity plus `tServer` literal keys), and `i18n:check` (all three).

##### 2c. Test infrastructure

**There is no unit-test framework.** No `*.spec.ts`, `*.test.ts(x)`, jest config or vitest config exist. `@nestjs/testing` is in backend devDeps but unused. `backend/src/saas/__validation__/runner.ts:4-6` states: "The existing codebase has no Jest configuration". **No ESLint is installed:** backend `lint` script exists (`eslint "{src,apps,libs,test}/**/*.ts"`) but there is no eslint package or binary and no root config. Only `backend/src/saas/.eslintrc.json` exists (a no-restricted-imports rule), so it is effectively not runnable. The **frontend has no tsconfig** and no type-check; only `vite build`.

| Category | Command(s) | DB? | Network/secrets? | Status at HEAD (run by me) |
|---|---|---|---|---|
| Root static checks (read-only Node, regex over source) | `npm run i18n:check-keys`, `i18n:check-literals`, `i18n:check-backend`, `i18n:check`, `rbac:check`, `tenant:check`, `ui:error-check`, `superuser:check`, `date:check`, `phone:check`, `doc:name-check`, `doc:meta-check`, `doc:license-autofill-check`, `candidate-conversion:check`, `agency-tenant:check`, `attendance-calc:check`, `attendance-calc:unit`, `dashboard-counter:check`, `dto-tenant:check`, `reports-phase-{a..e}:check`, `tenant-filter:check`, `applicant-tenant:check`, `phase1:check` | **No** | No | PASS: rbac, tenant, ui:error, superuser, date, phone, doc:name, doc:meta, candidate-conversion, attendance-calc:check, attendance-calc:unit, dashboard-counter, dto-tenant, reports-phase-a/c/d/e, applicant-tenant, i18n:check-literals (advisory). **FAIL (pre-existing baseline):** i18n:check-keys (4934 "missing": 4799 from the stray pseudo dir, plus 32 `settings.directZip.*` keys missing in each of de/ru/sk/tr, plus ENOENT on pseudo namespaces), i18n:check-backend (12 missing notification keys, e.g. `events.employeeContractExpiring.body`), doc:license-autofill-check (1), agency-tenant:check (2: EditApplicant/EditCandidate lax filter), reports-phase-b:check (3), tenant-filter:check (1: super-user-tenant-filter helper), phase1:check (1: Topbar settings link) |
| Backend type check | `cd backend && npx tsc --noEmit -p tsconfig.json` (no npm script; `build` runs `prisma generate` + nest build) | No | No (needs the existing generated Prisma client in node_modules) | PASS (rc 0, ~14 s). tsconfig is **lax**: `strictNullChecks:false`, `noImplicitAny:false`, `strictBindCallApply:false`, `skipLibCheck:true` |
| Backend SaaS unit suites | `cd backend && npm run saas:validate` → `src/saas/__validation__/all.ts` runs `feature-flags`, `als`, `rls` (pure SQL-string helpers), `registry`, `jobs`, `reports` `.check.ts` as ts-node children | **No** | No | PASS (6/6 suites) |
| Backend static scanners | `npm run saas:scan` / `saas:scan:strict` (`scripts/scan-tenant-safe.ts`, report-only; 390 findings), `saas:schema-lint` (0 issues), `saas:scan:annotations`, `saas:scan:raw-sql` (writes a report file) | No | No | scan and schema-lint run fine |
| Backend static harnesses that **write report files into `backend/reports/`** | `saas:phase2-runtime-inventory`, `saas:phase2-reports-validate` / `-status`, `saas:phase255-audit-retention-runbook-check` | No | No | Not run (they would dirty the tree) |
| In-process harnesses needing only a **SAFE-classified `DATABASE_URL` env value** (e.g. `postgres://x@localhost/x_fixture`), no real connection | `saas:phase2-job-context-harness` (`abortUnlessStaging`; only a fake prod URL string inside) | No connection; env var required | No | Not run (writes reports) |
| DB-backed equivalence/isolation/mutation harnesses | All other `saas:phase2-*`, `saas:phase24x-*`, `saas:phase25x-*`, `saas:phase26x-*`, `saas:phase3xx-*`, `saas:phase1-*`, e.g. `saas:phase247-attendance-{equivalence,isolation}`, `saas:phase248-attendance-mutation-isolation`, `saas:phase249-attendance-lock-period-isolation`, `saas:phase250-attendance-audit-backfill(-harness)`, `saas:phase2-finance-{equivalence,isolation,mutation-equivalence,mutation-isolation}`, `saas:phase230-audit-log-harness`, `saas:phase2-pilot-regression`, `notifications-scheduler-harness` (instantiates `PrismaService`) | **Yes**: `DATABASE_URL` or `--db=`. They use `pg.Client` plus fixtures `scripts/saas/phase2/__fixture__/*.sql` and refuse non-SAFE env (`classifyRuntimeEnv`: localhost + `_fixture`/`_test` db name, or staging hosts) | Local or staging Postgres; some are destructive on the fixture DB | Not run |
| Live HTTP probe | `saas:phase2-diagnostics` (`--base URL --token JWT`) | Needs a running app | JWT | Not run |
| DB/admin runners (not tests) | `db:migrate:*`, `saas:apply-migrations`, seeds, backfills | Yes | DB credentials | n/a |
| CI | `.github/workflows/backend-image.yml`: **`workflow_dispatch` only** (manual). Runs `backend/scripts/ci/verify-production-image.sh --install-prereqs`, which builds the Docker image, runs `image-checks.sh` (non-root, pg tools, migrate P3005/baseline path, TLS) and the full DR drill with local Postgres and an S3 simulator | Spins up its own Postgres in Docker | Docker plus internet for the build; no prod secrets | Not run. Docs say PR triggers were removed because Actions billing failed |

Notes:
- Root `scripts/apply-permission-decorators.mjs`, `codemod-date-format.mjs` and `codemod-date-input.mjs` **modify source**. They are codemods, not checks, and are not in package.json.
- `SAAS_PHASE2_TEST_STRATEGY.md` is historical. The authoritative lists are `package.json` and `backend/package.json`.

**Test commands runnable WITHOUT a database** (read-only, no network):
```
# repo root
npm run i18n:check-keys          # currently FAILS (baseline)
npm run i18n:check-literals      # advisory, exit 0
npm run i18n:check-backend       # currently FAILS (baseline)
npm run rbac:check
npm run tenant:check
npm run ui:error-check
npm run superuser:check
npm run date:check
npm run phone:check
npm run doc:name-check
npm run doc:meta-check
npm run doc:license-autofill-check   # FAILS (baseline)
npm run candidate-conversion:check
npm run agency-tenant:check          # FAILS (baseline)
npm run attendance-calc:check
npm run attendance-calc:unit
npm run dashboard-counter:check
npm run dto-tenant:check
npm run reports-phase-a:check  reports-phase-b:check(FAILS)  reports-phase-c:check  reports-phase-d:check  reports-phase-e:check
npm run tenant-filter:check          # FAILS (baseline)
npm run applicant-tenant:check
npm run phase1:check                 # FAILS (baseline)
# backend/
npx tsc --noEmit -p tsconfig.json    # PASS
npm run saas:validate                # PASS, 6 suites
npm run saas:schema-lint             # PASS
npm run saas:scan                    # report-only
# writes into backend/reports (DB-free, but dirties the tree):
npm run saas:phase2-runtime-inventory | saas:phase2-reports-validate | saas:phase255-audit-retention-runbook-check | saas:scan:raw-sql
# needs only DATABASE_URL set to a SAFE-classified value (no connection), writes reports:
npm run saas:phase2-job-context-harness
```

##### 2d. Database migration convention

There are three coexisting mechanisms.

1. **Prisma `migrate deploy` on folder migrations** (the production start path).
   - `backend/docker-entrypoint.sh` runs `npx --no-install prisma migrate deploy` before `node dist/src/main.js`, unless `SKIP_MIGRATIONS=1`. With `DATABASE_TLS_STRICT_MIGRATIONS=1` and `DATABASE_CA_CERT` it uses strict TLS.
   - Config: `backend/prisma.config.ts` (Prisma 7, datasource URL from env, `@prisma/adapter-pg` migrate adapter).
   - Prisma only picks up **sub-directories with `migration.sql`**: `profile_notes`, `saas_phase0_foundations`, `saas_phase1_tenant_backfill_prepare`, `saas_phase249_attendance_locked_period_tenant`, `saas_phase263_workflow_tenant_scope`, `saas_phase29_jobads_tenantid`, `saas_phase2_tenantid_denorm`, `saas_phase310_platform_audit_log`, `saas_phase316_jobtype_soft_delete`, `saas_phase319_workshop_tenant_scope`, `saas_phase33_per_tenant_uniques`, `saas_phase34_drop_employee_global_uniques`, `saas_phase39_drop_agency_is_system`. Most have a `migration.down.sql`, which Prisma ignores.
   - There is no `migration_lock.toml`. Existing DBs are **baselined** with `prisma migrate resolve --applied <dir>` for each folder (`backend/scripts/ci/image-checks.sh:130-137`, `docs/APP_PLATFORM_DEPLOYMENT.md:55-105`). A non-baselined non-empty DB fails with P3005 and the server does not start.
   - **`prisma migrate dev` / `db push` are not the workflow.** The `prisma:migrate` script exists but the schema has drifted from the migrations.
2. **Loose top-level `.sql` files** in `backend/prisma/migrations/` (`add_financial_records.sql`, `_consolidated_fix_production.sql`, …) and `backend/prisma/*.sql`, applied by the hand-rolled runners `backend/prisma/run-*.ts` (`npm run db:migrate:<name>`). `npm run db:migrate:all` (`prisma/run-all-migrations.ts`) runs every **top-level** `.sql` in `migrations/`, alphabetically, idempotently. `saas:apply-migrations` (`scripts/saas/phase1/apply-migrations.ts`) applies the phase0/phase1 folders and supports `--rollback`. Several phase-3 scripts apply their own folder's SQL.
3. **Boot-time idempotent DDL**:
   - `backend/src/main.ts` `runStartupMigrations()` (`:16-610`, raw `pg` client, all `IF NOT EXISTS`; errors are logged and the app still starts).
   - `PrismaService.onModuleInit` → `healAdditiveDrift()` (`backend/src/prisma/prisma.service.ts:52-210`; e.g. adds `attendance_locked_periods.employeeId`).
   - Several columns exist **only** through this path, and it can conflict with folder migrations (B4: `main.ts:243-246` re-creates a unique index that `saas_phase249` drops).

**How to add a new migration (recommended convention)**
- Create `backend/prisma/migrations/<name>/migration.sql` and `migration.down.sql`, using the `saas_phaseNNN_<topic>` style.
- Make the SQL idempotent: `IF NOT EXISTS`, `DO $$` guards, `BEGIN/COMMIT`, header comment. The DB may already contain parts of it via boot DDL, and `migrate deploy` runs it at the next container start.
- Update `schema.prisma` to match. Do not add equivalent boot-time DDL, or if a fallback is required, keep it consistent.
- If an operator script is needed, add a `ts-node` runner and an npm script (pattern `scripts/saas/phase3/per-tenant-unique-constraints.ts`, which reads the folder's SQL and is gated by `classifyRuntimeEnv`).
- Before adding unique constraints, add a read-only pre-check or report for duplicates.
- Environments already baselined will apply the new folder automatically through `migrate deploy`.

