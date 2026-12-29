# 04 — Security and Tenant Risk Assessment

| Item | Value |
|---|---|
| Inspected commit | `63527e88f8b4b93c02cddeb78912b69be2028526` |
| Scope | Authentication, authorization (RBAC), tenant isolation, document access paths, workflow/pipeline, notifications, attendance/finance bulk paths, input validation, file storage, dependencies |
| Method | Static code review with file:line evidence. An in-memory probe ran the compiled controllers through the real global `ValidationPipe`. The existing tenant scanners and DB harnesses ran on a disposable local fixture (`07`). `npm audit` was run. |
| Not done | No test against production. No HTTP exploitation against a running deployment. No production configuration or data was inspected. |
| Phase 1.0 update | Findings were reproduced over HTTP against the compiled application in production mode (pilot OFF) on a synthetic local fixture (`09`, `10`). SEC-27 … SEC-32 were added. §1 item 4 and §3.2 now separate confirmed code defects from the unverified incident root cause (REV-004). §7 defines release-blocking criteria (REV-007). |
| Phase 1.1-A update | SEC-27, SEC-01, SEC-12 and SEC-23 were remediated **in code** on the branch (`16`). Their tests now PASS in the production-mode suite on the synthetic fixture (`17`). Nothing is deployed. SEC-23 remains gated by BD-02 (production secrets unverified). See the note after the register in §4. |
| Phase 1.1-B update | Package A corrected the auth slice (`19`). Package B remediated the document paths of SEC-02, SEC-05, SEC-14, SEC-18, SEC-31 and SEC-32 **in code**, and partially SEC-07, SEC-13, SEC-21 and SEC-24 (`20`, `21`, `22`). SEC-15, SEC-16 (release blocker) and SEC-25 remain open. Nothing is deployed. See the second note after the register in §4. |
| Phase 1.1-C update | Private storage and document completion (`23`–`26`). SEC-15 **closed in code**. SEC-16 **remains open — release blocker**: new confidential uploads are private and confidential files are served only through authorised routes, but historical public-read objects, personal images (BD-46) and `fileUrl` in responses (BD-47) remain. REV-028 (BD-01 list override) remains a release blocker. Nothing is deployed; no production object or ACL was touched. See the third note after the register in §4. |
| Disclosure rule | This document names vulnerability classes, code locations and preconditions. It deliberately contains no ready-to-use exploit payloads. |

## 1. Executive summary

1. **Tenant isolation in production relies on incomplete per-endpoint checks.**
   - The SaaS tenant-enforcement layer (the Prisma "pilot", `getPilotScope().tenantWhere()`) is hard-disabled when the runtime is classified as production (`saas/tenancy/env-safety`). In production it returns `{}`.
   - Production protection was retrofitted per endpoint (`activeTenantWhere(caller)`, entity-tenant gates such as `isSameTenantAsCaller`). The retrofit is **incomplete**: many service methods are called without the caller, and the "no caller" branch is treated as an internal call and allowed.
2. **Three critical findings** (SEC-27 added in Phase 1.0):
   - **SEC-27**: the refresh endpoint trusts the refresh token before verifying it cryptographically, and the stored comparison value does not bind the full token. A session for another user can be obtained without that user's credentials. Unconditional. **Phase 1.1-A: closed in code, not deployed** (`16` §4, `17`).
   - **SEC-01**: the legacy login accepts a client-supplied tenant without a membership check. This is exploitable only if `TENANT_LOGIN_REQUIRED` is not `true` in production. **Phase 1.1-A: closed in code, not deployed** (`16` §5).
   - **SEC-02**: `PATCH /documents/:id` accepts an unvalidated body that is spread into the database update. That allows cross-tenant writes, mass-assignment of tenant/owner/status fields, and, via `fileUrl`, server-side file read or SSRF through the file-streaming path.
3. **Nine high findings:**
   - SEC-03: the systemic pilot gap.
   - SEC-04: employee search drops the agency scope.
   - SEC-05: by-id document mutations are not tenant-checked.
   - SEC-06: document notifications are broadcast to all tenants.
   - SEC-07: unscoped document read endpoints.
   - SEC-08: the legacy report engine has no tenant predicate (conditional).
   - SEC-09: workflow/pipeline cross-tenant reads and mutations (TW-024).
   - SEC-10: attendance create/bulk without a tenant check.
   - SEC-11: the "System Admin" role name acts as platform authority (business-dependent).
4. **TW-025 ("KLC documents visible in TempWorks").** Two separate statements are made, and they must not be merged (REV-004):
   - **Confirmed code defects.** The code contains paths that can show one tenant's documents to another tenant: session and document tenant drift (hypothesis (b)) and real cross-tenant vulnerabilities (hypothesis (c)). Phase 1.0 reproduced them over HTTP in production mode (`10` §4.1).
   - **Root cause of the reported incident: NOT_YET_VERIFIED.** No evidence links any of these defects to the specific customer report. Hypothesis (a), authorized access by a platform admin or a "System Admin" role holder, is equally open. The data needed is in §3.3 (BD-04). The data model has no master-tenant concept.
5. **Not every finding is a code bug alone.** SEC-01, SEC-08 and SEC-23 depend on production configuration values that are not known. SEC-11 depends on a business decision.

**Recommendation:** treat Phase 1 as a security release. Fix SEC-01, SEC-02 and the high findings before any functional phase. Add production-mode (pilot OFF) two-tenant tests, because the existing harnesses only test pilot-ON mode (I-2).

## 2. Tenancy model as actually implemented

| Concept | Implementation | Production behaviour |
|---|---|---|
| Tenant | `Tenant`. Users belong via `TenantMembership` (status `ACTIVE`/`SUSPENDED`/…) and a home `Agency.tenantId` | — |
| Session tenant | JWT `tenantId` (and `membershipId`). Fallback: `user.agency.tenantId` (`jwt.strategy.ts:127`) | Drifts after refresh and after 2FA (SEC-12) |
| Prisma pilot scope | `TenantPrismaService` / `getPilotScope().tenantWhere()` / ALS | `{}` (inert): requires `TENANT_PRISMA_PILOT_ENABLED` and a SAFE_CLONE/SAFE_STAGING classification |
| Per-endpoint retrofit | `activeTenantWhere(caller)`, `callerTenantWhere`, `isSameTenantAsCaller`, `resolveEntityTenantId`, `findByEntity`, `buildSuperUserTenantWhere*` | Applied to some list, detail and file paths; missing on by-id mutations, several reads, workflow, attendance create/bulk, recycle bin, notifications |
| Platform authority | `isPlatformAuthority` = `PlatformAdmin` row **or** role name "System Admin" (`super-user-tenant-filter.ts:30-37`); `RolesGuard` bypass for role name "System Admin" (`roles.guard.ts:45`) | A tenant-level "System Admin" can pass `?tenantId=<other>`; only the tenant's existence is checked |
| Document tenant | `Document.tenantId`: nullable, denormalised, no FK, no consistency constraint with the owner | List/KPIs filter on `Document.tenantId`; detail/file/by-entity gate on the owner's tenant (two different notions, SEC-13) |
| Master tenant | Not modelled | Any "TempWorks sees KLC" behaviour is either platform authority, a defect, or a vulnerability |

## 3. TW-025 classification: "KLC documents visible while working in TempWorks"

### 3.1 Paths validated

The full table of 25 document-related paths is in `02` TW-025 §2.2 (D1–D25). It covers listing, searching, KPIs, detail/preview, file bytes, bulk ZIP, by-entity, employee documents, editing, approval, renewal, archiving, deletion, upload (authenticated and public), expiring lists, compliance, dashboard, reports, notifications, digest, recycle bin, hard delete, the doc-type permission matrix, and workflow document reads.

| Path group | Production tenant scoping | Classification |
|---|---|---|
| List / search / KPIs (D1–D3) | `Document.tenantId = session tenant` for non-platform users; platform "All" = session tenant only | Correct in principle, but affected by tenant drift (SEC-12, SEC-13) |
| Detail / file / bulk / by-entity (D4–D7) | Entity-tenant gate; passes when the owner tenant is NULL or the caller has no tenant | Partially implemented (L-3) |
| Employee documents, compliance, certifications via the employees module (D8) | **None** | Confirmed bug (SEC-07) |
| Edit / approve / renew / archive / unarchive / delete (D9–D13) | **None** (`findOne(id)` called without the caller) | Confirmed bug (SEC-02, SEC-05) |
| Upload: authenticated (D14) / public (D15) | By-id only / none | Confirmed bug (SEC-14, SEC-15) |
| Expiring list, compliance endpoints (D16–D17) | **None** | Confirmed bug (SEC-07) |
| Dashboard (D18) | Owner-or-document-tenant OR predicate | Partially implemented; counts drifted documents |
| Reports (D19) | **None** in the legacy engine unless `TENANT_SAFE_REPORTS_ENABLED=true` | Confirmed bug, conditional (SEC-08) |
| Notifications (D20) | **None**: recipients are SA/HRM/CO in every tenant | Confirmed bug (SEC-06) |
| Digest (D21) | Owner tenant, recipient's home tenant | Mostly correct |
| Recycle bin, hard delete (D22–D23) | **None** | Confirmed bug (SEC-07, SEC-24) |
| Workflow document reads (D25) | **None** | Confirmed bug (SEC-09) |

### 3.2 Verdict per hypothesis

Each verdict below is about the **code**: whether a path exists that produces the reported symptom. It is not a verdict about the **cause of the reported incident**, which stays NOT_YET_VERIFIED for every hypothesis until the §3.3 data is available.

| Hypothesis | Verdict (code) | Basis |
|---|---|---|
| (a) Authorized master-tenant / multi-tenant access | **BUSINESS_CLARIFICATION_REQUIRED** | Possible only if the reporter is a PlatformAdmin or holds the "System Admin" role (role-name authority), or is a multi-membership user who switched tenants. No master-tenant model exists. |
| (b) Selected-tenant filter defect | **CONFIRMED_BUG** in code (reproduced: `10` §4.1, SEC-12); incident link NOT_YET_VERIFIED | Session tenant drift after token refresh (≤ 15 min) and after 2FA login. "All Tenants" means the session tenant on Documents but all tenants on Employees. `Document.tenantId` drifts from the owner on reassignment, renew, public upload and the caller fallback. |
| (c) Actual cross-tenant vulnerability | **CONFIRMED_BUG** in code (reproduced: `10` §4.1); incident link NOT_YET_VERIFIED | SEC-01, SEC-02, SEC-05, SEC-06, SEC-07, SEC-08, SEC-09 code paths |

### 3.3 Data needed to identify the root cause of the specific report (NOT_YET_VERIFIED)

The product owner or operations team should provide (read-only, without sharing secrets):
1. The reporter's user ID and role name, whether a `PlatformAdmin` row exists for them, their `TenantMembership` rows and their home agency's tenant.
2. The IDs of the KLC documents that were seen. For each: `documents.tenantId` compared with the owner entity's `tenantId`.
3. The screen where they were seen (Documents list, dashboard, notification bell or email, report, workflow page).
4. These production configuration values: `NODE_ENV`, `TENANT_LOGIN_REQUIRED`, `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_ENABLED`. Values only, never secrets.

## 4. Consolidated security register

Severity reflects production behaviour at the baseline commit. "Cond." = depends on an unknown production configuration value. All entries are **VERIFIED by code reading** unless the Proof column says otherwise. Original audit IDs (C-*, H-*, M-*, L-*, I-*, X-*, AD-*, B*, L1–L12) are cross-referenced so the detail in `02` can be found.

| ID | Sev. | Finding | Evidence (file:line @ 63527e8) | Preconditions | Proof | Fix phase |
|---|---|---|---|---|---|---|
| SEC-01 (C-1) | **Critical** (cond.) | Legacy `POST /auth/login` copies client-supplied `tenantId`/`membershipId` into the JWT without checking membership. All tenant gates then treat the caller as a member of that tenant. | `auth.controller.ts:43-61` (intersection body type ⇒ not validated); `auth.service.ts:221-224, 465, 476-480`; `jwt.strategy.ts:127` | Valid account without 2FA; `TENANT_LOGIN_REQUIRED !== 'true'` in production (unknown); the target tenant's UUID | Static, plus an in-process probe: the `tenantId` key survives the validation pipe | 1 |
| SEC-02 (C-2) | **Critical** | `PATCH /documents/:id`: the body is typed `Partial<CreateDocumentDto>`, so it is not validated, and it is spread into `document.update`. This allows: (i) a cross-tenant write by ID; (ii) mass-assignment of `tenantId`, `entityType`/`entityId`, `status`, verification and audit fields, `deletedAt`/`archivedAt`; (iii) setting `fileUrl`, which `fetchDocumentBuffer` resolves as a local path without a traversal check, or fetches over HTTP. That gives server-side file read and SSRF through `GET /documents/:id/file`. It also provides an uncontrolled "un-approve" path (TW-009). | `documents.controller.ts:235-241`; `documents.service.ts:990-1052` (L1010 spread, L1023 only `docId` removed); `documents.service.ts:92-107, 553-575` | `documents:update` (HR Manager and Compliance Officer by default) | Static, plus an in-process probe: `name`, `status`, `tenantId`, `fileUrl`, `entityId` survive the pipe. File read **not executed**. | 1 |
| SEC-03 | High (systemic) | The pilot scope is inert in production. Every method that relies only on `scope().tenantWhere()`, `workflowReadWhere()` or `tenantWhereFor()` is unscoped. | `saas/tenancy/env-safety`; `pipeline.service.ts:158-195`; `recycle-bin.service.ts:165-168` | Production classification | Static, plus harness design (I-2) | 1 |
| SEC-04 (X-1) | High | `EmployeesService.findAll`: when `search` is present, `where.OR = [...]` **overwrites** the external-actor scope `where.OR = [{agencyId}, {id in grants}]`. `driversOnly` widens the result further. | `employees.service.ts:109-150` (L120 vs L126, ~L145) | Any tenant user who types in the employee search box | Static | 1 |
| SEC-05 (H-2) | High | Document by-ID mutations (verify, update, renew, archive, unarchive, delete) never pass the caller, so the tenant gate returns "allowed" | `documents.service.ts:190-196` ("no caller ⇒ allow"); controller passes only `user.id` (`documents.controller.ts:214,230,240,251,260,271`) | Holder of `documents:update`/`create`/`delete`; the document UUID | Static | 1 |
| SEC-06 (H-1) | High | Document notifications (upload, verify, reject, expiry, renew) go to every ACTIVE System Admin/HR Manager/Compliance Officer **in every tenant**, in-app and by email. The text includes document and person names. | `notifications.service.ts:62-68, 89-92, 1522-1595`; callers `documents.service.ts:926,960,1228,1248,1376` | Production classification (`narrowingTenantId()` = null) | Static | 1 |
| SEC-07 (H-3) | High | Unscoped document reads: `GET /documents/expiring`; `/compliance/*` (including a mutating `GET generate-alerts`); `/employees/:id/documents\|compliance\|certifications`; recycle-bin list, counts, related and restore | `documents.service.ts:1516-1525`; `compliance.service.ts:56-260`; `employees.service.ts:666-725`; `recycle-bin.service.ts`, `restore.service.ts:37-45` | Authenticated user with the read permission; entity UUID for the employee paths | Static | 1 |
| SEC-08 (H-4) | High (cond.) | Legacy report engine (`/reports/preview`, `/reports/:id/run`) has no tenant predicate on document sources | `reports.service.ts:43-57, 175-480, 792-801, 1320-1450` | `TENANT_SAFE_REPORTS_ENABLED` not `true` (default false); `reports:*` + `documents:read` | Static; `saas:phase2-reports-validate`: 0/25 sources READY | 1 |
| SEC-09 (TW-024 L1–L12) | High | Workflow/pipeline: list of all tenants' workflows (L1); by-ID board, candidates and stats with PII (L2); stage details unscoped even with the pilot on (L3); candidate assignments returned without a tenant gate, including private notes (L4); notes add/delete without tenant or author checks (L5); assignment hard delete (L6); legacy employee workflow (L7); cross-workflow stage reorder (L8); new assignments stamped `tenantId NULL` (L9); the unassigned-candidates picker's search overwrites its tenant clause (L10); legacy `/workflow` counts and lists (L11) | `pipeline.service.ts:199-216, 218-226, 440-448, 665-683, 750, 825-886, 993-1035, 1092-1200, 1202-1287, 1538-1552, 1651-1700, 1902-1929`; `workflow.service.ts:73-134, 240-371` | `workflow:read` (all roles, including Read Only); write roles for the mutations | Static. The fixture harnesses `phase261`/`phase262` pass, but only in pilot-ON mode. | 1 |
| SEC-10 (B2) | High | Attendance create, upsert, bulk-apply and bulk paths do not thread the caller and apply no agency or tenant check in production | `attendance.controller.ts:92,101,111`; `attendance.service.ts:229-237` | `attendance:create`; an employee UUID | Static | 1 |
| SEC-11 (H-5, X-4, AD-7) | High (business-dependent) | The role **name** "System Admin" is treated as platform authority: `RolesGuard` bypass and cross-tenant `?tenantId=` override on documents, dashboard, employees and workflows; it can also edit global settings (digest schedule, document types) | `roles.guard.ts:45`; `super-user-tenant-filter.ts:30-37, 74-90` | Customer tenants have users with the "System Admin" role (unknown) | Static | 1 (after decision BD-01) |
| SEC-12 (M-1) | Medium | Session tenant drift: `refreshTokens` drops `tenantId`/`membershipId`; 2FA login drops the selected tenant; the frontend does not refresh `current_user` after a token refresh | `auth.service.ts:~569, 424`; `jwt.strategy.ts:127`; `src/app/services/api.ts:177-195`; `Topbar.tsx:412-418` | Multi-membership user | Static | 1 |
| SEC-13 (M-2, L-3) | Medium | `Document.tenantId` drifts from the owner's tenant: reassignment does not cascade; `create` falls back to the caller tenant; `renew`/public upload write NULL. List and detail use different tenant notions. The gate passes when the owner tenant is NULL. | `documents.service.ts:190-226, 870-872, 1318, 1341`; `saas/platform-admin/super-tenant-edit.ts:39-76` | Data condition | Static (data volume NOT_YET_VERIFIED) | 1 (code) + data backfill |
| SEC-14 (M-3) | Medium | Authenticated upload into another tenant's entity (`assertEntityOwnedByActiveTenant` is pilot-only) | `documents.service.ts:228-275, 805-986` | `documents:create`; a foreign entity UUID | Static | 1 |
| SEC-15 (M-4) | Medium | Public upload endpoint (`@Public`) can attach documents to, or overwrite the photo of, **any** applicant UUID. Documents are created with `tenantId NULL`. With the local storage driver, a crafted `entityId` reaches path joining. | `documents.controller.ts:134-160`; `documents.service.ts:651-801` (L670-688); `storage.service.ts:179` | No authentication; an applicant UUID | Static | 1 |
| SEC-16 (M-5) | Medium | Files are stored `public-read`; raw `fileUrl` is returned to clients; local `/uploads` is served statically without auth; `SignedUrlService` is unused. ADR-006 is not implemented. | `storage.service.ts:163,175`; `main.ts:705`; `DocumentPreview.tsx:177-205` | A leaked URL | Static | 3 (design) / 1 (stop returning `fileUrl` where feasible) |
| SEC-17 (M-6) | Medium | `@Roles` and `@RequirePermission` are OR-combined, so revoking a permission from a built-in role is ineffective | `roles.guard.ts:47` | — | Static | 1 (decision on semantics) |
| SEC-18 | Medium | Contracts `documentId` (create/update) is accepted as-is (`@IsUUID` only), with no check of owner, type or tenant. This lets a contract link to any document (IDOR). | `contracts/dto/contract.dto.ts:25-28, 52-56`; `contracts.service.ts:110, 214` | `contracts` write permission | Static | 1 |
| SEC-19 | Medium | `/profile-notes` controller has no `@Roles`/`@RequirePermission`: any authenticated user (including Read Only and agency users) can create, update or delete notes for any profile in their tenant, or for NULL-tenant profiles. There is no author check. | `profile-notes.controller.ts:17, 156-190` | Authenticated | Static | 1 |
| SEC-20 | Medium | `DELETE /logs` and `DELETE /logs/:id`: `clearLogs`/`deleteOne` have no tenant filter, so a tenant-level System Admin can soft-delete other tenants' audit logs | `logs.controller.ts:58-83`; `logs.service.ts:242-260` | "System Admin" role + `logs:delete` | Static | 1 |
| SEC-21 (I-3) | Medium | About 60 `@Body()` parameters typed `Partial<…>`, as intersections, inline objects or `any` are neither validated nor whitelisted. The premise of `dto-tenant-whitelist-check.mjs` is therefore incomplete. | grep of `*.controller.ts`; probe | Varies by endpoint | Static, plus probe for 2 endpoints | 1 (mutation routes) / later (rest) |
| SEC-22 (B3) | Medium | Attendance lock bypass via overflow dates: an invalid date like Feb 30 passes validation, the lock is checked for February, and the row is stored in March | `attendance.service.ts:540-551, 1821, 1846-1856` | `attendance:create` | Static, plus a Node date check | 1 |
| SEC-23 (L-1, L-2) | Low (cond.) | JWT secrets fall back to hard-coded defaults with no boot assertion; 2FA codes are generated with `Math.random()` | `jwt.strategy.ts:40`; `auth.service.ts:353, 1159, 1163` | Production secret not set (unknown) | Static | 1 |
| SEC-24 | Low | `HardDeleteService.execute` does not require `deletedAt` (it can hard-delete live or archived documents through the API), does not purge storage, and does not null out contract references | `recycle-bin/hard-delete.service.ts:20-25, 52-80, 132-160` | "System Admin" + `recycle-bin:delete` | Static | 1 (deletedAt guard) / 3 (purge, retention) |
| SEC-25 (AD-8) | Low | `updatePreferences` passes arbitrary non-matrix keys into `notificationPreference.update` (mass-assignment on the user's own row) | `notifications.service.ts:606-611` | Authenticated | Static (impact not tested) | 1 |
| SEC-26 | Info | (a) `GET` public job-type counts are unauthenticated. (b) The tracked root `.env` holds only public `VITE_*` client values. (c) Some historical docs and seed scripts contain **localhost development** passwords for synthetic fixture accounts. No production secret was found in tracked files. (d) The doc-type permission matrix is never enforced (I-1). | `git ls-files`; `backend/.env.example`; `documents.service.ts:1529-1546` | — | Static | Backlog |
| **SEC-27** | **Critical** | `POST /auth/refresh` reads claims from the refresh token **before** any cryptographic verification (no signature, expiry, purpose, issuer or audience check), and the stored comparison value is a truncating hash that does **not** bind the full token. Consequence: a session for another user can be obtained without that user's credentials. Reproduction details are intentionally kept out of this document (local, git-ignored evidence only). | `auth.controller.ts:111-117` (claims read without verification); `auth.service.ts:554-578` (comparison and rotation); `auth.service.ts:1146-1168` (token claims) | Knowledge of an identifier of the target user, and the target having logged in at least once | **Reproduced over HTTP** (`AUTH-REFRESH-FORGED-01`, `AUTH-REFRESH-PREFIX-01`) | 1.1-A (first; plan in `14`) |
| **SEC-28** | High | Cross-tenant workflow **mutations** beyond L1–L12: assigning a candidate, advancing an assignment, flagging progress, renaming a stage and renaming a workflow of another tenant | `pipeline.service.ts` `assignCandidate` (:685), `advanceToStage` (:1289), `toggleProgressFlag` (:1556), `updateStage` (:580), `updateWorkflow` (:388) | Workflow write role; target UUIDs | Reproduced (`WF-ASSIGN/ADVANCE/FLAG/STAGE-UPDATE/UPDATE-CROSS-01`) | 1 |
| **SEC-29** | Medium | `PATCH /notifications/:id/read` marks any user's notification read (IDOR); the bulk variants are scoped | `notifications.controller.ts:91`; `notifications.service.ts:440` `markAsRead(notificationId)` (no user filter) | Authenticated; notification UUID | Reproduced (`NOTIF-READ-CROSS-01`) | 1 |
| **SEC-30** | Medium | `GET /logs` lists other tenants' audit entries (read counterpart of SEC-20) | `logs.controller.ts:18-20`; `logs.service.ts:115` `findAll` | `logs:read` (most roles) | Reproduced (`LOG-LIST-CROSS-01`) | 1 |
| **SEC-31** | Medium | `GET /employees/:employeeId/contracts` returns another tenant's employee's contracts | `contracts.controller.ts:21,25-27`; `contracts.service.ts:82` `list(employeeId)` | Contracts read role | Reproduced (`DOC-CONTRACT-LIST-CROSS-01`) | 1 |
| **SEC-32** | Medium | `PATCH /compliance/alerts/:id` updates another tenant's compliance alert | `compliance.controller.ts:69-71`; `compliance.service.ts:128` `updateAlert` | Compliance update role | Reproduced (`COMP-ALERT-UPDATE-CROSS-01`) | 1 |
| **SEC-33** | High | Stage-approval gate bypass: `PATCH /workflows/progress/:id` can set a stage to `COMPLETED` without any approval check; once the source stage is completed, `advanceToStage` no longer evaluates the approval gate | `pipeline.service.ts` `updateProgress`; `advanceToStage` (gate only for `IN_PROGRESS`/`ACTIVE` source stages) | Workflow write role, same tenant | Reproduced (`WF-APPROVAL-BYPASS-COMPLETE-01`, Phase 1.0-R) | 1 |
| **SEC-34** | Medium | `updateStage` stores `approverUserIds` without checking that the users are members of the workflow's tenant; together with SEC-28 a foreign user becomes an effective approver | `pipeline.service.ts` `updateStage` (:580) | Workflow write role | Reproduced (`WF-APPROVER-CONFIG-FOREIGN-01`, Phase 1.0-R) | 1 |

**Phase 1.0-R update (`13`).** SEC-33 and SEC-34 were added. SEC-21 is now reproduced for `deletedAt` on `PATCH /employees/:id` (`tenantId` is stripped there). SEC-09 **L10** is **latent**: the picker route is shadowed by `GET /workflows/:id`, so the defective code cannot be reached over HTTP in this build (functional defect FUNC-01, `13` §10). The SEC-27 description above was reduced to the defect class.

**Phase 1.0 reproduction status.** The HTTP outcome of every entry (reproduced, secure, decision probe, or not tested) is in `10` §7. Two severity re-assessments are **proposed**, not applied, pending review:
- SEC-25: Low → Medium. The mass-assignment re-points the caller's preference row to another user (`NOTIF-PREFS-MASS-01`).
- SEC-23: treat as Critical until BD-02 confirms the JWT secrets are set. The server boots without them, and a token signed with the public default is accepted (`AUTH-JWT-*`).

**Phase 1.1-A update (`16`, `17`).** The table below records the status of each remediated finding. "Closed in code" means fixed on the branch and proven by PASS results in the production-mode suite on the synthetic fixture. It does **not** mean deployed. The register rows above keep their original descriptions as the record of the defect.

| ID | Status | Fix | Evidence | Remaining |
|---|---|---|---|---|
| SEC-27 | **Closed in code** | Refresh verified before any claim is used; pinned algorithm, issuer, audience, type; full-token HMAC digest; atomic single-use rotation; access tokens bound to the session | `AUTH-REFRESH-FORGED-01`, `AUTH-REFRESH-PREFIX-01` → PASS; 25 tests in `09-session-security` | Option A limitations (`18` §8) are accepted design limits |
| SEC-01 | **Closed in code** | Concrete `LoginDto` (whitelist); the service never reads a client tenant or membership; server-side scope resolution | 3 tests → PASS | — |
| SEC-12 | **Closed in code** | Tenant preserved through refresh, switch, 2FA (selection bound into the challenge id, no schema change) and the frontend `/me` sync; per-request membership and tenant checks | 5 tests → PASS; 2FA and tenant tests | — |
| SEC-23 | **Closed in code; deployment gated by BD-02** | Validated, independent secrets at boot, with no defaults and no bypass; CSPRNG 2FA codes | 2 tests → PASS; 6 `AUTH-CFG-*` tests | Production values unverified (BD-02), so this is not claimed resolved in production |

**Phase 1.1-B update — Package B, document security (`20`, `21`, `22`).** These findings were remediated **in code** on the branch for the **document paths only**. Evidence is PASS results in the production-mode suite on the synthetic fixture. Nothing is deployed and no production data was changed. A broader finding is not closed because one document path was fixed.

| ID | Status | Fix | Evidence | Remaining |
|---|---|---|---|---|
| SEC-02 | **Closed in code (document paths)** | `UpdateDocumentMetadataDto` allow-list (400 on protected keys); safe storage reader (root, symlink, approved remote bases read by key, limits) | DOC-PATCH-CROSS-01, DOC-META-*-01, DOC-STORAGE-TRAVERSAL/SSRF-01/02, DOCP-ALLOWLIST-*, DOCP-STORAGE-SYMLINK-01 → PASS | SEC-16 (below) |
| SEC-05 | **Closed in code** | Central `DocumentAccessPolicy`; every mutation is locked, re-decided and conditional; no "no caller ⇒ allow" | DOC-*-CROSS-01 mutations, DOCP-* → PASS | — |
| SEC-07 | **Partially remediated** | Document, compliance, employee sub-resource and recycle-bin DOCUMENT reads scoped by the policy | DOC-EXPIRING/EMP-SUBRES-CROSS-01, COMP-*-CROSS-01, RB-LIST/RESTORE-CROSS-01 → PASS | Non-document recycle-bin types; other modules |
| SEC-13 | **Partially remediated** | Owner-authoritative tenant in code (upload, renew, public upload, alerts), fail-closed on inconsistent rows | DOCP-ORPHAN-01, DOCP-MISMATCH-MUT-01 → PASS | Existing data: BD-09; read-only report and remediation plan in `20` §5, not executed |
| SEC-14 | **Closed in code** | Owner checked before storage and again inside the transaction | DOC-UPLOAD-CROSS-01, DOCP-CANDIDATE-UPLOAD-01 → PASS | — |
| SEC-15 | **Open** (hardened) | Live-applicant UUID required; tenant stamped from the applicant | DOC-PUBLIC-UPLOAD-01 still XFAIL | Application token and apply-flow change |
| SEC-16 | **Open — release blocker** | Not changed (storage-model change) | DOC-STORAGE-STATIC-UNAUTH-01 XFAIL | Private storage conversion (`20` §6) |
| SEC-18 | **Closed in code** | Linked document must be readable and belong to the same employee | DOC-CONTRACT-LINK-CROSS-01, DOCP-CONTRACT-* → PASS | — |
| SEC-21 | **Partially remediated** | Document bodies (PATCH, bulk download, type permissions) validated | DOCP-ALLOWLIST-* → PASS | Other bodies, e.g. EMP-MASS-DELETEDAT-01 (XFAIL) |
| SEC-24 | **Partially remediated** | Permanent delete only for soft-deleted documents, locked and conditional | RB-HARD-LIVE-01 → PASS | Storage purge, contract references, retention |
| SEC-25 | **Open** | No document path | NOTIF-PREFS-MASS-01 XFAIL | Notifications package |
| SEC-31 | **Closed in code** | Contracts list requires access to the employee | DOC-CONTRACT-LIST-CROSS-01 → PASS | — |
| SEC-32 | **Closed in code** | Alert update checked within the caller's alert scope; explicit fields | COMP-ALERT-UPDATE-CROSS-01, DOCP-COMP-ALERT-SAME-01 → PASS | — |

**Phase 1.1-C update — private storage and document completion (`23`, `25`).** Code remediation on the branch, behaviourally verified on the synthetic fixture with the local storage driver. Nothing deployed; no production operation performed.

| ID | Status | Fix | Evidence | Remaining |
|---|---|---|---|---|
| SEC-15 | **Closed in code** | Short-lived HMAC capability issued by the public submit, bound to the applicant id, verified before any DB or storage work; photo replacement covered; per-applicant cap | DOC-PUBLIC-UPLOAD-01 XFAIL → PASS; DOCC-PUBLIC-* PASS | Token not revocable before expiry (`23` §9) |
| SEC-16 | **Open — release blocker** (partially remediated in code) | Asset classes from the server-built key; confidential uploads `private`; static `/uploads` allow-list (public assets and personal images only); authorised streaming with `no-store` for documents and all attachment types; frontend moved off stored URLs; read-only inventory tool | DOC-STORAGE-STATIC-UNAUTH-01 XFAIL → PASS; DOCC-STATIC-*, DOCC-FILE-*, DOCC-ATT-*, DOCC-INVENTORY-01 PASS | **Production operation:** convert historical public-read confidential objects (`24` §5), verify S3 on an isolated bucket (`24` §6). **Pending BDs:** BD-46 personal images, BD-47 `fileUrl` in responses |
| SEC-13 | **Partially remediated** (extended) | Attendance split and owner moves fail closed; report extended (`23` §5) | DOCC-OWNER-* PASS | Data: BD-09 |
| SEC-18 | **Closed in code** (extended) | Existing inconsistent contract links revalidated on read, not rewritten (REV-030) | DOCC-CONTRACT-LINKS-01 PASS | — |
| SEC-24 | **Partially remediated** | Restore vs permanent delete race verified | DOCC-RACE-RESTORE-PURGE-01 PASS | Storage purge, retention |
| SEC-11 / BD-01 (REV-028) | **Open — release blocker** | Switch `DOCUMENT_LIST_OVERRIDE_AUTHORITY=platform-admin` prepared; default unchanged | BD01-DOC-SCOPE-MATRIX OBSERVED | BD-01 |

Also new (REV-027, REV-031): action-specific document capabilities (`23` §3) and bounded bulk archives (`23` §7).

**Phase 1.2 update — approved tenant decisions (Package A) and workflow and notes security (Package B) (`27` – `32`).** Statuses use the Phase 1.2 vocabulary:
- **CLOSED_IN_CODE**: fixed on the branch and proven by PASS results in the production-mode suite (pilot off, synthetic fixture);
- **PARTIALLY_REMEDIATED**;
- **OPEN**;
- **BLOCKED**.

**CLOSED_IN_CODE is not production closure.** Nothing is deployed; no production data, object or ACL was touched.

| ID | Status | Fix | Evidence (final run, `30`) | Remaining |
|---|---|---|---|---|
| SEC-11 / BD-01 / REV-028 | **CLOSED_IN_CODE** | Platform authority only from a `PlatformAdmin` row whose level covers the request; every role-name bypass removed, including `DOCUMENT_LIST_OVERRIDE_AUTHORITY`; `@PlatformOnly(level)` on platform-wide endpoints; roles held per selected tenant (`31` §1) | `14-tenant-authority`, `BD01-*`, `WF-PICKER-SYSADMIN-01` → PASS | BD-07 (role OR permission) |
| SEC-04 | **CLOSED_IN_CODE** | Employee search and drivers filter can no longer widen scope; the session tenant decides lists, details and KPIs (BD-05) | `EMP-SEARCH-SCOPE-*`, `EMP-DRIVERS-SCOPE-*`, `BD05-*` → PASS | — |
| SEC-20 | **CLOSED_IN_CODE** (delete paths) | Clearing all logs is platform-only (SUPER); deleting a missing or foreign entry is a 404 | 4 tests → PASS | SEC-30 (log list) OPEN |
| SEC-16 | **PARTIALLY_REMEDIATED — release blocker** | Personal images private (BD-46); no confidential locators in responses (BD-47); isolated S3 emulator verification 7/7 (`27` §3) | `13`, `15`, `WF-NO-LOCATORS-01` → PASS | Historical production objects not converted (`24` §5), no provider-bucket verification, no deployment (`27` §4 R1, R6) |
| SEC-09 (TW-024 L1–L12) | **CLOSED_IN_CODE** for L1–L11 and the BD-01 part of L12 | `WorkflowAccessPolicy`, pilot-independent (`28` §2–§3, `29`) | 15 former XFAILs → PASS; `17-workflow-policy` | L12 global-template listing under a platform filter: BD-06 (probe) |
| SEC-28 | **CLOSED_IN_CODE** | Same policy for every workflow mutation; configured users must be tenant members | 7 former XFAILs → PASS | — |
| SEC-33 | **CLOSED_IN_CODE** | One transition gate for advance and for PATCH completion / skip (`28` §4) | `WF-APPROVAL-BYPASS-COMPLETE-01`, `WF-PROGRESS-SKIP-GATE-01` → PASS | BD-31 (stage rules) unchanged |
| SEC-34 | **CLOSED_IN_CODE** | Approvers checked at configuration **and** counted only if current members of the assignment's tenant | `WF-APPROVER-CONFIG-FOREIGN-01`, `WF-APPROVE-XTENANT-*` → PASS | Legacy foreign approver lists fail closed until corrected |
| SEC-19 / REV-035 | **CLOSED_IN_CODE** (tenant scope, action permission, lifecycle) | Profile notes and attachments under one rule; Read Only can no longer write (`28` §7.1); stage notes tenant-scoped, deleted notes hidden (`28` §7) | 10 `PN-*` tests and `WF-NOTE-*` → PASS | Author / privacy rules: BD-30, BD-32 OPEN |
| SEC-07 | **PARTIALLY_REMEDIATED** | Workflow by-id reads and mutations now scoped (in addition to Phase 1.1-B) | `29` | Attendance, reports and other modules |
| SEC-21 | **PARTIALLY_REMEDIATED** | Workflow bodies explicit; stage fields whitelisted | `WF-MASS-TENANT-01` → PASS | `EMP-MASS-DELETEDAT-01` XFAIL |
| SEC-22 | **PARTIALLY_REMEDIATED** | Progress status validated (400, not 500) | `WF-PROGRESS-STATUS-INVALID-01` → PASS | `ATT-INVALID-DATE-01` XFAIL (attendance, out of scope) |
| SEC-17 | **OPEN** | Unchanged (BD-07 pending) | `BD07-PERMISSION-REVOKE` OBSERVED | BD-07 |
| SEC-06, SEC-08, SEC-10, SEC-25, SEC-29, SEC-30 | **OPEN** | Outside Packages A and B (notifications, reports, attendance, logs); excluded by the stop condition | 9 XFAIL tests | Next authorised phase |

REV findings of the Phase 1.2 authorization:
- REV-033: CLOSED_IN_CODE (runbook correction).
- REV-034: CLOSED_IN_CODE.
- REV-035: CLOSED_IN_CODE, with BD-30 / BD-32 pending.
- REV-036: CLOSED_IN_CODE; limits documented.
- REV-037: **Confidential File References = BD-47** (corrected in Phase 1.3 by REV-044; the Phase 1.2 statement "not defined" was wrong). CLOSED_IN_CODE together with REV-040 (`27` §2.5, `34` §3).

### Phase 1.3 status (`33` – `36`)

The complete register after Phase 1.3 — status, code evidence, behavioural evidence, gaps, operational prerequisites and release-blocker flag for SEC-01 … SEC-34 — is **`36` §1**. Changes in Phase 1.3:

| Finding | Status after Phase 1.3 | Change | Tests |
|---|---|---|---|
| SEC-06 | **CLOSED_IN_CODE** | Recipients from the subject's tenant (membership, tenant role, permission); audit alerts and bulk-import results no longer broadcast | `NOTIF-FANOUT-*`, `NOTIF-ATTRIBUTION-01`, `NOTIF-THIRD-TENANT-01`, `NOTIF-TENANT-ROLE-01`, `NOTIF-WORKFLOW-MEMBERS-01` |
| SEC-08 | **CLOSED_IN_CODE** | Engine-level tenant predicate on primary and joined tables, flag-independent | `REP-*-CROSS-*`, `REP-JOIN-*`, `REP-FILTER-WIDEN-01`, `REP-COUNT-CROSS-01` |
| SEC-10 | **CLOSED_IN_CODE** | Tenant gate before every attendance mutation; all-or-nothing bulk | `ATT-*-CROSS-01`, `ATT-EXPORT-PROFILE-CROSS-01` |
| SEC-21 | **PARTIALLY_REMEDIATED** | Employee, settings, work permit, visa, company profile, preferences bodies validated | `EMP-MASS-*`, `SET-JOBTYPE-MASS-01`, `WP/VISA-MASS-REPARENT-01`, `CP-*` |
| SEC-22 | **CLOSED_IN_CODE** | Strict calendar dates | `ATT-INVALID-DATE-01`, `ATT-BULKAPPLY-INVALID-*` |
| SEC-25 / SEC-29 | **CLOSED_IN_CODE** | Typed preferences; recipient-only read state | `NOTIF-PREFS-*`, `NOTIF-READ/UNREAD-CROSS-01`, `NOTIF-OWN-MANAGE-01` |
| SEC-30 | **CLOSED_IN_CODE** | Session-tenant predicate on audit list, stats, detail, export | `LOG-*` (7 tests) |
| SEC-03 / SEC-07 | **PARTIALLY_REMEDIATED** | Residue: finance, fleet and job ads rely on `activeTenantWhere` (unscoped for a session without a tenant, BD-45) | — (no HTTP tests in scope) |
| SEC-11 (REV-039) | **CLOSED_IN_CODE** | Platform authority per operation, not per HTTP method | `PA-ACTION-*` |
| SEC-16 (REV-040) | **PARTIALLY_REMEDIATED — release blocker** | All response shapes sanitised; production objects unchanged | `REV040-*` |

The security suite has **no** remaining expected failures (0 XFAIL). That does not make the system secure in production: see `36` (zero XFAIL is not complete security).

### Phase 2 status (`38` – `41`)

Phase 2 was functional development; its security work was bounded to the review items REV-045 – REV-049 (`40`). The register is still `36` §1, now with SEC-35.

| Item | Status after Phase 2 | Change | Tests |
|---|---|---|---|
| REV-045 (SEC-08 follow-up) | **CLOSED_IN_CODE** | Report rows whose stored tenant conflicts with the owner's tenant are excluded from primary and joined rows | `REP-TENANT-CONFLICT-01` – `-03` |
| REV-046 (SEC-06 follow-up) | **CLOSED_IN_CODE** | Notification subject resolution with explicit outcomes; unresolved or conflicting subjects notify nobody | `notification-subject.selftest.mjs` (7); legacy `notifications-isolation` cases 9, 11 |
| REV-047 (SEC-03 / SEC-07 residue) | **CLOSED_IN_CODE for finance, vehicles, workshops, maintenance, job ads** | Strict caller predicates; five real defects fixed (cross-tenant finance update and create, tenantless sessions listing every tenant, unscoped workshop / maintenance detail, unscoped job ads) | `ISO-*` (file 28) |
| REV-048 (SEC-21 follow-up) | **CLOSED_IN_CODE** (guard) | Static mutation-body guard in the suite; three unsafe bodies fixed (public and staff applicant create, workflow-stage update) | `MASS-*`, guard self-test |
| REV-049 (dependencies) | OPEN | Inventory re-verified, unchanged; framework upgrade needs BD-14 | `11` §6 |
| SEC-03 / SEC-07 | PARTIALLY_REMEDIATED | The finance / fleet / job-ads residue now has production-mode HTTP isolation tests and refuses tenantless non-platform sessions; BD-45 (tenant-less session semantics) is still pending | `ISO-*-NOTENANT-01` |
| **SEC-35 (new)** | **OPEN — release blocker** | Attendance payroll locks are not tenant-scoped: a tenant can lock and unlock another tenant's payroll month and sees the locking user's name and e-mail. Confirmed at runtime; not fixed (needs BD-41 and the B4 index migration; a migration-free mitigation is the first recommended Phase 3 item) | Runtime probe, not committed (`40` §8) |

Phase 2's functional changes added protections that the suite now checks: owner fields cannot be changed through verify / reject, revert needs its own permission (`documents:revert-verification`), document return contexts accept internal routes only and are cleared on logout, login and tenant switch, and the preview uses the protected streaming endpoint (no public file URLs). Totals: 494 tests, 483 PASS, 11 OBSERVED, 0 XFAIL, 0 FAIL (`39` §1). Zero XFAIL still is not complete security (`36`).

### Phase 3 status (`42` – `47`)

| Item | Status after Phase 3 | Change | Tests |
|---|---|---|---|
| **SEC-35** | **Fixed in code; release blocker until the production migration is authorized and verified** | Caller-aware lock / unlock / list / enforcement, cross-tenant operations refused, fail-closed lock checks, advisory-lock serialisation, no cross-tenant locker identity, boot DDL removed. The uniqueness migration (the only authorized schema change, BD-41-A) was validated locally on synthetic databases | `29-phase3-payroll-locks` (18), legacy `phase249` (13/13), migration validation 62/62 (`47`) |
| REV-053 (notifications) | **CLOSED_IN_CODE** | Document digest: shared tenant audience (membership, per-tenant `documents:read`), owner-tenant consistency, shared Bratislava expiry rule, removed and suspended users excluded | `35-phase3-document-digest` (7), digest rules harness (17) |
| REV-054 (conversion integrity) | **OPEN — recorded** | A candidate without nationality fails conversion with an unhandled 500 after an employee number is consumed; no employee is created. Design proposed (`42` §6.2), not implemented (decision pending) | `P3-CONVERT-NATIONALITY` (OBSERVED) |
| Dashboard document figures | **Tightened** | Document counters need per-tenant document-read authority; `reports:read` alone no longer yields them | `30-phase3-dashboard-counters` (7) |
| SEC-24 (retention) | PARTIALLY_REMEDIATED (unchanged) | Archive / restore audited; restore into an active renewal chain refused; no storage destruction path exists. Retention, legal hold and destruction stay pending (BD-23 remainder) | `33-phase3-archive-lifecycle` (9) |

Every other register status is unchanged. Release gates stay pending: BD-02, BD-07, BD-09, BD-14, BD-44, BD-45, BD-48, the SEC-16 historical migration, real provider-bucket verification, the SEC-35 operational migration and production verification, and final operational validation. Zero XFAIL is not sufficient evidence of production readiness.

### Phase 4 status (`48` – `53`)

| Item | Status after Phase 4 | Change | Tests |
|---|---|---|---|
| **SEC-35** | **Fixed in code (BD-41-A + BD-41-B); still a release blocker** until the production migration is authorized and verified | A tenant-wide lock now blocks every employee of that tenant and never another tenant (BD-41-B). One fail-closed policy covers every attendance mutation and supporting-document action (REV-055). Lock audit is atomic (REV-056). Recovery documentation is corrected (REV-057) | `41-phase4-tenant-payroll-lock` (8), lock self-test, legacy `phase249` 13/13, SEC-35 validation 62/62; negative controls NC-06A/B |
| REV-054 (conversion integrity) | **CLOSED_IN_CODE (Verified)** | Validation before any write; one transaction with rollback; no invented personal data | `43-phase4-conversion` (5), `P3-CONVERT-NATIONALITY-01`; NC-05 |
| REV-058 (contract end) | **CLOSED_IN_CODE (Verified)** | The termination document, the end date and the link are written in one transaction; the original contract document is never overwritten; the CHECK constraint refuses the old overwrite | `40-*` (6); NC-07, NC-07B |
| Private notes (BD-30 / BD-32) | **CLOSED_IN_CODE (Verified)** | One note policy: private notes only for the author and the owning tenant's System Admins, applied before the latest-3 limit; private notes the caller may not see are answered as not found | `42-*`, `BD30-*`, `BD32-*`; NC-03A/B |
| Workflow transitions (BD-31) | **CLOSED_IN_CODE (Verified)** for forward transitions | Documents and approval gates on every forward path; no skipping; misconfigured approval stages cannot complete | `45-*`, `BD31-*`; NC-01, NC-02 |
| Global templates (BD-06) | **Verified** | PlatformAdmin-only modification; tenant execution data isolated | `BD06-*` (3) |
| REV-059 (digest limits) | **OPEN — deferred to Phase 5** | 5,000-document scan limit, pagination, per-event preferences, recipient authorization before delivery, deduplication, scheduling | — |

**New migrations.** Three additive migrations were added: TW-006, BD-32 and TW-005. They are validated **locally only** (`52`). Like SEC-35, they must be applied in production and verified before a release that contains the Phase 4 code. That application is **not authorized**. The fresh migration chain still fails at `profile_notes` (MIG-01, unchanged).

Release gates stay pending:
- BD-02, BD-07, BD-09, BD-14, BD-44, BD-45, BD-48;
- the SEC-16 historical migration and real provider-bucket verification;
- the SEC-35, TW-006, BD-32 and TW-005 production migrations, and the BD-32 historical backfill;
- final operational validation.

Zero XFAIL is not sufficient evidence of production readiness.

### Phase 5 status (`54` – `59`)

| Item | Status after Phase 5 | Change | Tests |
|---|---|---|---|
| **SEC-21** (global configuration) | **Global configuration part CLOSED_IN_CODE (Verified)**; the rest of SEC-21 unchanged | BD-48: create / update / delete of global document types, job categories and notification rules, and the reminder intervals, need `@PlatformOnly('OPERATOR')` | `P5-BD48-GLOBAL-CONFIG-01`, `SET-JOBTYPE-MASS-01` (now as PlatformAdmin, assertion unchanged); NC-14 |
| REV-059 (notification delivery) | **CLOSED_IN_CODE (Verified)** | Digest cursor batches (no 5,000 ceiling); preferences fail closed; recipient, permission, preference, subject and document revalidated immediately before delivery; durable dedup ledger; SENT only on transport acceptance; claim token and lease | `47-phase5-notifications` (25); NC-08, NC-10 – NC-12, NC-15 |
| SEC-06 follow-up | Unchanged (CLOSED_IN_CODE) and strengthened: the audience is re-checked at delivery | — | `P5-AUDIENCE-01`, `P5-OUTBOX-REVALIDATE-01` |
| REV-060 – REV-063 | **CLOSED_IN_CODE (Verified)** | Conversion tenant integrity under lock; one note ownership policy; conflicting stage-note attribution refused; required documents fail closed | `46-phase5-package-a` (15) |
| F-1 (new, pre-existing) | **OPEN** (not a security defect) | `apiFetch` drops the error `code`, so the localized error catalogue is unused for API errors | Browser P5BR-13 observation |

**New migrations.** TW-023, TW-022 and TW-021 are validated **locally only** (`57`). Their production application is not authorized.

Zero XFAIL is not sufficient evidence of production readiness.

### Phase 6 status (`60` – `67`)

| Item | Status after Phase 6 | Change | Tests |
|---|---|---|---|
| REV-066 (digest preferences per event) | **CLOSED_IN_CODE (Verified)** | Each digest row filtered on its own event's preference; an unreadable preference never delivers, never consumes, and is retried at delivery (digest; non-digest e-mail since `24affb2`) | `P6-DIGEST-PREF-*` (3), `P6-REM-RETRY-01`; NC-16 |
| REV-067 (e-mail intervals, dedup) | **CLOSED_IN_CODE (Verified)** | One `EMAIL` ledger key per logical reminder; Send Me / Send All are snapshots; **Send All needs SUPER** | `P6-DIGEST-NO-REPEAT-01`, `-SEND-ALL-AUTH-01`; NC-17 |
| REV-068 / R-4 (durable digest, multi-instance) | **CLOSED_IN_CODE (Verified)**; delivery at least once, exactly-once not claimed | Durable runs, claim token and lease, token-conditional settlement | `P6-DIGEST-INSTANCES-01`, `-CRASH-RESUME-01`; NC-18, NC-19 |
| REV-069 (bounded processing) | **CLOSED_IN_CODE (Verified)**; memory not measured | Batches, cursors, per-message limit | `P6-DIGEST-BOUNDED-01` |
| REV-070 (ownership, delivery revalidation) | **CLOSED_IN_CODE (Verified)**; delivery does not re-check the document type or interval configuration (`60` §10 item 3) | One ownership rule for in-app, digest and manual paths; revalidation before transport | `P6-DIGEST-REVALIDATE-01`, `P6-INAPP-OWNERSHIP-01`; NC-20, NC-30 |
| REV-071 (platform authority revalidation) | **CLOSED_IN_CODE (Verified)** for the paths that call `revalidateActorInTx`; attendance-lock, document and individual finance paths do not call it (`60` §10 item 7) | Platform row re-read `FOR SHARE` with level check | `P6-PLATFORM-DOWNGRADE-01`, `-REMOVED-01`; NC-21 |
| R-3 (contract and workflow deadline dedup) | **CLOSED_IN_CODE (Verified)** | Subject ledger; `LIMIT 5000` removed | `P6-SUBJECT-*` (2) |
| F-1 (localized API errors) | **CLOSED (Verified)**; not a security defect. Server text that looks internal is never shown | Structured error, sanitized parameters, six-language catalogue | 175-check script; P6BR-03, P6BR-15 |
| Note reminders (TW-019) | **Verified**: private-note confidentiality, tenant scope, no note text in notifications | Canonical note policy; assignee must read the note | test 50 (13); NC-23 |
| Appointments (TW-020) | **Verified**: tenant scope before filters; 404 on foreign scope; BD-10 grants give no access; conversion under lock | — | test 51 (13); NC-24 |
| Bulk finance (TW-026) | **Verified**: separate permission, BD-05 tenant selection, one transaction, idempotency, payroll locks on bulk and individual paths, aggregate + per-record audit | — | test 52 (14); NC-25 – NC-29; P6BR-10 – 14 |
| SEC-35 follow-up (BD-41-C) | Financial mutations of employee records respect the employee and tenant-wide payroll locks; historical global locks unchanged | — | `P6-BULK-LOCK-*`, `P6-FIN-LOCK-INDIVIDUAL-01` |
| **RR-01 (new)** | **OPEN — release blocker for SEC-16** (rule 7) | `backend/scripts/dr/spaces-sync.mjs` (`upload`, line 129), called by `restore.sh:325`, re-uploads every restored object with `ACL: 'public-read'`. A disaster-recovery restore would re-expose confidential documents and personal images. Pre-existing since the imported snapshot; not fixed (code change needs its own review and authorization) | None; proposed restore test in `67` §7 |
| **L-1 (new, operational)** | **OPEN — release gate** | `backend/docker-entrypoint.sh` runs `prisma migrate deploy` on every container start unless `SKIP_MIGRATIONS=1`; deploying the image would apply the twelve pending migrations without their preflights | `67` §2.3, §8.4 |
| **L-2 (new, operational)** | **OPEN** | No production-capable migration tool: the guarded executor, preflight and reconciliation refuse non-loopback hosts | `67` §2.3 |

**Known limitations kept open (not security fixes):** retry of a non-digest e-mail with an unreadable preference has no back-off; the 30 s provider timeout and stale settlement after a recovered outbox claim are untested; a `FAILED` digest run has no operator reset (`60` §10).

**New migrations.** Five Phase 6 migrations are validated **locally only** (`65`). Their production application is not authorized; with SEC-35, TW-006, BD-32, TW-005, TW-021 – TW-023 there are twelve pending migrations (`67` §8). MIG-01 is unchanged.

Zero XFAIL is not sufficient evidence of production readiness.

### 4.1 Workflow-specific (TW-024) summary

The 12 workflow/pipeline paths (L1–L12) are detailed in `02` § TW-024 and its security addendum. Shared templates (`Workflow.tenantId NULL`) must stay readable and usable by every tenant (decision BD-06), while tenant-specific configuration and candidate execution (assignments, progress, approvals, notes) must be scoped to the owning tenant. Today neither distinction is enforced in production. **Phase 1.2:** both are enforced in code on the branch by the `WorkflowAccessPolicy`, pilot off (`28`, `29`). Global templates stay readable and assignable, and tenants can no longer modify them (BD-06 itself is still pending). Not deployed.

### 4.2 Dependency vulnerabilities (`npm audit`, baseline)

| Package set | Critical | High | Moderate | Low | Notes |
|---|---|---|---|---|---|
| Root (frontend) | 0 | 2 | 1 | 0 | `lodash` (`_.template`), `react-router` (vendored turbo-stream deserialization) |
| `backend/` | 2 | 27 | 13 | 1 | Critical: `cross-spawn` (Windows batch-file command injection; low relevance on Linux containers), `proxy-addr` (IP spoofing via IPv4-mapped IPv6 trust subnet). Highs include `@nestjs/platform-express`, `body-parser`, `multer`, `nodemailer`, `path-to-regexp`, `js-yaml`, `prisma` toolchain, `adm-zip`, `tmp` |

Dependency upgrades are **not** part of the functional requirements. The governance rules forbid unnecessary dependency changes and unrelated refactoring. The recommendation is a separate, product-owner-approved maintenance item (BD-14). In Phase 1, assess only `proxy-addr` (whether `trust proxy` is configured) and `multer`/`body-parser` (upload paths). Raw output: `07` §5. The full register (runtime vs dev, direct vs transitive, exposure per package) is in `11`.

## 5. Production configuration unknowns

| Value | Why it matters | Findings affected |
|---|---|---|
| `NODE_ENV` / runtime classification | Determines whether the pilot is inert (assumed: production ⇒ inert) | SEC-03, SEC-06, SEC-07, SEC-09 |
| `TENANT_LOGIN_REQUIRED` | If not `true`, the legacy login with tenant injection is reachable | SEC-01 |
| `TENANT_SAFE_REPORTS_ENABLED` | If not `true`, the legacy report engine is used | SEC-08 |
| `TENANT_PRISMA_PILOT_ENABLED` | Pilot activation (only effective in SAFE environments) | SEC-03 |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` set | Defaults are hard-coded | SEC-23 |
| Storage driver (Spaces vs local) | Local driver path joining and static `/uploads` | SEC-02, SEC-15, SEC-16 |
| Whether the API sits behind a proxy (`trust proxy`) | `proxy-addr` advisory relevance | §4.2 |

The product owner or operations team is asked to confirm these values (not secrets) before Phase 1 is finalised (BD-02).

## 6. Recommended Phase 1 remediation order

Each step comes with production-mode tests (`06` §3). Steps 1–4 have no schema change.

0. **Refresh-token verification (SEC-27, added in Phase 1.0).** Verify every token cryptographically (signature, expiry, algorithm, issuer, audience, purpose) before any claim is used; bind the full token with a keyed digest; rotate atomically; revoke on reuse; refuse to boot in production without strong, distinct JWT secrets (SEC-23). Full proposal: `14`. **Implemented in Phase 1.1-A** (`16`), with the review's modifications: no kill switches (REV-016) and no account-wide revocation on reuse (REV-018). Deployment and rollback: `18`.

1. **Validation and mass-assignment:**
   - Introduce `UpdateDocumentDto` (an explicit whitelist).
   - Type `/auth/login` with a real DTO class that ignores tenant fields.
   - Add a static guard that fails on non-class `@Body()` types on mutation routes (extend `scripts/dto-tenant-whitelist-check.mjs`).
   - Harden `fetchDocumentBuffer` (storage-root prefix check, host allow-list, no arbitrary fetch).
2. **Authentication:**
   - Resolve the tenant server-side at login.
   - Carry and re-validate `tenantId`/`membershipId` in the refresh token and through 2FA.
   - Refresh `current_user` after a token refresh.
   - Assert on boot that JWT secrets are set (production only).
   - Use a CSPRNG for 2FA codes.
3. **Caller threading and one document access helper:** `assertDocumentAccess(doc, caller, action)` for findOne, file, bulk, update, verify, renew, archive, unarchive, remove, upload, contracts `documentId` and the employees-module document endpoints. Internal callers pass an explicit system principal; the "no caller ⇒ allow" branch is removed.
4. **Production-mode scoping** using the existing helpers (`activeTenantWhere`, `callerTenantWhere`, `buildSuperUserTenantWhere*`), with no new framework, for:
   - workflow/pipeline (L1–L12, with the global-template rule);
   - the employee search scope (SEC-04);
   - recycle bin;
   - compliance;
   - expiring documents;
   - attendance create/bulk;
   - logs delete;
   - profile-notes RBAC;
   - notification recipient scoping by the owner's tenant;
   - the legacy reports engine (tenant clause, or refuse non-ready sources).
5. **Data consistency:**
   - A **read-only dry-run report** of `documents.tenantId` vs the owner's tenant mismatches.
   - The backfill script itself (idempotent, dry-run by default) is prepared but is run on production only by operations after approval.
   - Stamp the tenant on `renew`, public upload and new assignments.
   - Cascade the tenant when an entity is reassigned.
6. **Deferred to a business decision:** "System Admin" semantics (SEC-11), master-tenant expectations, `@Roles` OR semantics (SEC-17), and what "All Tenants" means.

Every step must keep platform-admin behaviour working. The step-3 change will reveal internal callers that relied on "no caller ⇒ allow"; these are enumerated and converted first (for example contracts sync and license autofill).

## 7. Security release-blocking criteria (REV-007)

These criteria apply to every release of Software 2 work, from the first Phase 1.1 slice onwards. They cannot be relaxed at the implementer's or reviewer's discretion. Only the product owner can accept a risk, and only in the way described in rule 3.

1. **Critical findings are never deferred.** A release is blocked while any Critical finding is open in the released code. SEC-01 and SEC-27 are closed in code on the Phase 1.1-A branch. SEC-02 is closed in code for the document paths on the Phase 1.1-B branch (`20`). SEC-23 is closed in code but gated by BD-02 until the secrets are confirmed. **SEC-16** (unauthenticated static `/uploads` and public-read objects; after Phase 1.1-C: historical public-read objects, personal images and `fileUrl` in responses, `23` §2.4) is an explicit **release blocker** for any release that relies on document confidentiality (`20` §6), even though it is rated Medium. After Phase 1.2 the code side (personal images, response locators) is closed; the blocker remains the conversion of historical production objects and the operational verification (`27` §4). A finding counts as closed only when its Phase 1.0 tests are PASS in the production-mode suite on the release commit.
2. **Conditional Criticals stay blocking** until the condition is confirmed in writing (BD-02). Even then, the code fix stays in scope, because configuration can change.
3. **High findings** block a release unless the product owner signs a written risk acceptance. It must name the finding, the reason, the compensating control and an expiry date not later than the next release. It is recorded in `08` §3 and `PROGRESS.md`. An expired acceptance blocks again.
4. **The suite is the gate.** On the release commit, `node test/security/run.mjs` must exit 0. There may be no FAIL, XPASS or SETUP_ERROR, and every previously-PASS test must still pass.
5. **Expectation entries are removed only with their fix.** An `expectations.mjs` entry is removed in the same change that turns its test into a PASS. An XPASS without a fix is investigated; the entry is never deleted to make the run green.
6. **No test is weakened or skipped** to obtain a release (governance rule, `00`). A test may change only with a documented reason reviewed independently.
7. **New findings default to blocking.** A defect found during implementation is registered here and in the suite before release. It is classified by these rules, not by convenience.
8. **Schema changes** (any phase) are released only after the migration has been applied to a production-shaped fixture (Mode B, `09` §2.2), and the suite has run on it. MIG-01 and MIG-02 (`10` §6) must not be made worse.


### Phase 7A status (`68` – `77`)

| Item | Status after Phase 7A | Change | Evidence |
|---|---|---|---|
| **RR-01** (DR restore wrote `public-read`) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)**; real provider / CDN behaviour OPERATIONALLY_PENDING | The ACL comes from the storage policy and is verified after each write; backups are private; extraction is safe | `70`; drill C1 – C10; gate step 13 |
| **L-1** (start-up DDL, `migrate deploy` in the entrypoint) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | No DDL at start-up; a read-only readiness check refuses a mismatched schema; no bypass | `69` §2.5; container test 40 / 40 |
| **L-2** (no production-capable migration tool) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)**; production use needs its own authorization | `release-migrate` with advisory lock, manifest, checksums and evidence | `69` §2.4; 50 / 50 |
| **MIG-01** | **CLOSED_IN_CODE (VERIFIED_LOCALLY)**; the actual production history is unknown → Phase 7B | Baseline B0 plus a consolidated release migration; applied migrations untouched | `69` |
| REV-072 – REV-075, REV-077 (financial integrity) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | `71` §3, `64` §15 | test 60 |
| REV-076 (delivery revalidation) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | `56` §11 | test 61 |
| BD-07 (role AND permission) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | `71` §2.1 | test 60, 08 |
| BD-08 (notification recipients) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | `71` §2.3 | test 61 |
| BD-45 (tenantless principals) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)**; production report → Phase 7B | `71` §2.2 | test 60 |
| BD-14 (dependencies) | **PARTIALLY_REMEDIATED**: 0 critical. The 2 remaining high (adm-zip, tmp dev-only) are not reachable from a request; their majors need separate approval | `71` §1 | gate step 15 |
| #42 (membership grants by role name) | **OPEN — PENDING decision** | Unchanged; recorded | `71` §2.4 |
| Default-role grant gaps under BD-07 | **OPEN — PENDING decision** (fails closed; functional impact, including self-service routes for five roles) | Nothing granted | `evidence/phase7a/authz/default-role-grant-gaps.md` |
| Unvalidated mutation bodies (E3) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)**: 47 reviewed; three global settings now platform-only | `72` §3 | test 62, gate step 7 |
| SEC-16 (historical public objects) | **OPERATIONALLY_PENDING**: conversion and provider / CDN verification | unchanged | `74` items 19 – 21 |
| BD-02, BD-09, BD-44 | **PENDING decisions / operational** | unchanged | `74` items 8, 9, 14 |

Zero XFAIL, a green build and a passing subset are not release readiness. The release blocker register and the go / no-go matrix are in `76`.

### Phase 7A-RBAC status (`80` – `86`)

| Item | Status after Phase 7A-RBAC | Change | Evidence |
|---|---|---|---|
| REV-078 / D-07 (permission sync resets grants; seed and legacy scripts change grants) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | Separate operations P1 – P6; registration grants nobody; reconciliation read-only; approved checksummed change sets; history table; legacy commands refuse | `82`; permission-safety A7 1 – 16; NC-45, NC-31, NC-32, NC-42 |
| #42 / D-01 (membership administration by role name) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | `tenants:manage-members` with System Admin and session-tenant match; last-administrator guard under an advisory lock | `83`; test 66; NC-35, NC-36 |
| Default-role grant gaps under BD-07 (252 pairs) / D-02 | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** for a fresh installation; an existing installation receives nothing automatically (Phase 7B change set) | Final matrix; every pair reconciled; 1 PENDING_BLOCKED pair recorded | `81`; gap reconciliation; tests 69, 70 (Profile B) |
| S-1 (own-account routes refused for five roles) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | `@OwnAccount()` identity-bound routes with a field allowlist | `83`; test 65; NC-33, NC-34 |
| D-03 (bulk import without membership) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | One transaction per user with its membership; no backfill | `83`; test 67; NC-37 |
| REV-081 (PlatformOnly replaced role and permission) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | Platform level AND role AND permission | `85`; test 64; NC-38 |
| **REV-082 (2026-12-07):** `/users/:id` deactivation, soft deletion, role change and agency reassignment could remove a company's last active administrator (no D-01 lock, no invariant, single-tenant view); the same routes did not check the target's company | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | One canonical policy (`tenant-admin-invariant.ts`): D-01 lock of every related tenant (ascending), transaction-time actor re-validation, invariant in every tenant the user administered, audit in the transaction; foreign-company target 404, cross-company agency 403; agency override of `tenants:manage-members` under the same invariant | `83` §5; test 71 (Profiles A and B); NC-46, NC-47 |
| REV-082 residual: a deliberate global revocation of `tenants:manage-members` from System Admin (Roles UI / change set) can leave companies without an administrator | **PENDING (PD-REV082-01, product owner)** — not refused, not restored; impact recorded in the role audit and reported by `administration-impact.ts` | none beyond the impact report | `83` §5.5; `P7AR-REV082-GLOBAL-IMPACT-01` |
| REV-080 (membership permission overrides) | **NOT ACTIVATED (by decision)**: stored rows unchanged and unused; proposal only | none | `85` §5 |
| **New (E3):** `/applicants/:id` routes without a session-tenant predicate (pilot off) — cross-tenant read / update / soft-delete by id | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | `ApplicantTenantInterceptor` (BD-05 rule of the employee detail) | `81` §10; `P7AR-APPLICANT-TENANT-01`; NC-44 |
| **New (E4):** deletion-request review queue (`POST /applicants/delete-requests`) without a session-tenant predicate (pilot off) — a tenant's System Admin / HR Manager listed every tenant's requests (candidate names, requester e-mails, reasons) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | Session-tenant predicate on the candidate (own stamp, else its agency's tenant); platform authority unchanged | `81` §10; `P7AR-R10-QUEUE-TENANT-01`; NC-43 |
| **New (E4, functional):** the SPA read the review queue with `GET /applicants/delete-requests`, which `GET /applicants/:id` answers 404 — the queue was always empty for its reviewers | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | The SPA uses the existing `POST` contract; no new route | `84`; browser `P7ARBR-10-AGENCY-DELETE-REQUEST` |
| **New (E2):** report sources joining documents / compliance / agencies reachable with `reports:*` only (R-09 indirect path) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | Every joined module's permission required | `81` §3; `P7AR-R09-REPORT-SOURCES-01` |
| BD-09 probes | **OBSERVED** (unchanged, allowed by the authorization) | none | suite Profile A: 3 OBSERVED |
| D-04 residual dependency majors | **PENDING decision** | none | `71` §1 |


## 8. PD-REV082-01 and Phase 7B update (2026-12-07; `87` – `94`)

| Finding | Status | Change | Evidence |
|---|---|---|---|
| Global revocation of `tenants:manage-members` (Roles UI or change set) could leave active companies without an administrator (REV-082 residual; interim behaviour: applied with impact recorded) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** — PD-REV082-01 approved | Refused in the mutation transaction under the exclusive administration lock, on the final state, with the canonical D-01 definition; full rollback; platform-level refusal diagnostic; change sets require the guard (fail closed) | `88`; `P7AR-PD082-*`, A7-17 – A7-21; NC-48 – NC-50 |
| A global change and a tenant-local administrator removal could interleave (each checking a different administrator) | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | One protocol: administration lock (exclusive global / shared tenant-local) before company and row locks | `88` §2; `P7AR-PD082-CONCURRENT-*`, A7-19; NC-50 |
| SUPER agency → company reassignment could end the home-company administration of a company's last administrator | **CLOSED_IN_CODE (VERIFIED_LOCALLY)** | Same D-01 protection as other removals | `88` §5; `P7AR-PD082-AGENCY-REASSIGN-01` |
| Production configuration unknowns (§5), production data, storage and backups | **UNVERIFIED — Phase 7B BLOCKED** (no authorized read-only access) | none; nothing inspected | `89` – `93` |
