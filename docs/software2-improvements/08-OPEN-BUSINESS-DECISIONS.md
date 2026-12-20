# 08 — Open Business Decisions

These decisions belong to the product owner. Each entry states:
- the question;
- the options found in the current code;
- the implementer's **recommendation** (a proposal only, not a decision);
- the phase whose work it blocks.

When a decision is made, record the answer, the date and the decision-maker in the "Decision" column. `PROGRESS.md` links to these IDs.

Status legend:
- **Open:** not decided yet.
- **Decided:** answered by the product owner.
- **Superseded:** replaced by a later decision.

## 1. Cross-cutting decisions (block Phase 1 design)

| ID | Question | Current behaviour (verified) | Recommendation | Blocks | Status / Decision |
|---|---|---|---|---|---|
| BD-01 | Is the **"System Admin" role** a platform-wide (cross-tenant) role or a tenant administrator role? | The role name bypasses `RolesGuard`, is treated as platform authority for `?tenantId=` overrides (documents, dashboard, employees, workflows), and may edit global settings (SEC-11, AD-7) | Tenant administrator. Make platform authority depend only on `PlatformAdmin` (ADR-005). Keep the existing PlatformAdmin bypass. | Phase 1 (SEC-11), TW-010, TW-024, TW-025 | **Decided 2026-12-04 (product owner, Phase 1.2 authorization).** System Admin is a tenant administrator. Platform authority comes only from a `PlatformAdmin` record with its level respected; no role-name bypass; a PlatformAdmin row alone grants no unrestricted permissions. Implemented (`31` §1) |
| BD-02 | Confirm these production configuration **values** (not secrets): `NODE_ENV`, `TENANT_LOGIN_REQUIRED`, `TENANT_SAFE_REPORTS_ENABLED`, `TENANT_PRISMA_PILOT_ENABLED`, that `JWT_SECRET` and `JWT_REFRESH_SECRET` are set, the storage driver, whether `trust proxy` is configured | Unknown to the implementer | Operations confirms them in writing | Severity of SEC-01, SEC-08, SEC-23; Phase 1 priorities | Open. **Deployment gate for Phase 1.1-A**: JWT secrets present and valid, plus the new `JWT_REFRESH_DIGEST_SECRET` (`18` §1) |
| BD-03 | Should TempWorks act as a **master tenant** over KLC (or any tenant over another)? If so: read-only or full access? Documents only, or all modules? | Not modelled; no master-tenant concept exists | No master tenant. Cross-tenant access only through PlatformAdmin, with audit logging. | TW-025, Phase 1 | **Decided 2026-12-04 (product owner, Phase 1.2 authorization).** No implicit master tenant; cross-tenant access only through explicit platform authority or valid memberships. Implemented (`31` §2) |
| BD-04 | Provide the facts of the **TW-025 report**: reporter user ID and role, PlatformAdmin row or not, memberships, home tenant, document IDs seen, screen used (see `04` §3.3) | — | Operations collects these read-only | Root cause of TW-025 (NOT_YET_VERIFIED) | Open |
| BD-05 | What does **"All Tenants"** mean, and for whom? | Documents: the session tenant only, even for platform users. Employees: all tenants for platform users. Non-platform multi-membership users have no "all my tenants" view. | Platform users: truly all tenants. Multi-membership users: one tenant at a time (current intent) unless BD-10 says otherwise. | TW-010, TW-025, Phase 1 | **Decided 2026-12-04 (product owner, Phase 1.2 authorization).** "All Tenants" = the tenants the principal is authorised for, derived server-side; a selection only narrows, an unauthorised selection is rejected; a role in one tenant grants nothing in another; mutations need an explicit tenant; lists and KPIs consistent. Implemented (`31` §3) |
| BD-06 | **Global workflow templates** (`Workflow.tenantId NULL`): real shared templates or legacy data? Can tenants assign candidates directly to a global template, or must they copy it first? Should the platform tenant filter include global templates? | All workflows are visible to all tenants in production (L1) | Global templates are readable by all and copied into the tenant before use. Execution (assignments, progress, notes) is always tenant-stamped. | TW-024 (Phase 1), TW-020 | Open. Phase 1.2 introduced no shared-template semantics: global templates stay readable and assignable (stamped with the candidate's tenant); only their **modification** by a tenant is refused (`28` §6) |
| BD-07 | Should `@Roles(...)` and `@RequirePermission(...)` be **AND** (a permission revocation takes effect) or stay **OR**? | OR: revoking a permission from a built-in role has no effect (SEC-17) | Introduce AND semantics behind a flag after a permission audit; keep OR until then | Phase 1 (decision only) | Open |
| BD-08 | **Notification recipients across tenants:** should TempWorks HQ staff receive notifications or digests about customer tenants? What should happen to historical cross-tenant notification rows? | All SA/HRM/CO users in every tenant receive document notifications (SEC-06) | Only members of the document owner's tenant (plus PlatformAdmin if opted in). Leave historical rows as they are; do not delete records. | Phase 1 | Open |
| BD-09 | Approve the **document tenant backfill**: set `documents.tenantId` to the owner's tenant after a dry-run report; triage rows whose owner tenant is NULL | Drift exists in code paths; data volume unknown | Dry-run report first, reviewed by the product owner. Operations then runs the idempotent update; production is never touched by the implementer. | Phase 1 data step | Open. Phase 1.2 rewrites no rows. Workflow assignments with conflicting tenant metadata fail closed for every tenant; NULL-stamped legacy rows are attributed to their owner's tenant at read time; the read-only report lists both (`28` §5, `30` §6). 2026-12-18: the tenant-safe report runtime applies the same read-time attribution (`105` PR-02, §9); this approves no backfill, which DB-02/DB-05 exclude from any release |
| BD-10 | Should platform **SUPPORT**-level admins have cross-tenant document read access? Should employees shared through `EmployeeAgencyAccess` expose their documents to the grantee tenant? | SUPPORT can read; shared employees' documents are hidden by `findByEntity` | SUPPORT read-only with audit; keep shared employees' documents hidden unless requested | Phase 1 | **Decided 2026-12-04 (product owner, Phase 1.2 authorization).** Employee sharing (`EmployeeAgencyAccess`) does not imply document sharing. Implemented (`31` §4). The SUPPORT-level question is answered by BD-01: platform levels are respected (read needs SUPPORT) |
| BD-11 | Is a **one-time forced re-login** acceptable when refresh tokens start carrying and re-validating the tenant? | — | Yes; announce it to users | Phase 1 | **Approved** (Phase 1.1-A authorization): one-time forced reauthentication at a future **authorized** deployment; approval does not authorize execution against production (`18` §2) |
| BD-12 | When should **private file storage and signed URLs** (ADR-006, accepted but not implemented) be delivered? Existing objects would need re-ACL. | Objects are `public-read` (SEC-16) | Design in Phase 3 together with TW-004 (preview proxy). In Phase 1, stop exposing `fileUrl` where the authenticated proxy already exists. | Phase 3 | Open |
| BD-13 | **Feature-flag policy** for behaviour that could block in-flight work (for example enforcing required documents at stage transitions, stricter tenant filters on NULL-tenant data) | — | Default-off flags per tenant for workflow enforcement; security fixes are not flagged | Phases 1–4 | Open |
| BD-14 | Schedule a separate **dependency maintenance** item for the `npm audit` findings (backend: 2 critical, 27 high) | Not in the functional scope | A separate, approved maintenance PR after Phase 1. Phase 1 only assesses `proxy-addr`, `multer` and `body-parser` exposure. | Maintenance | Open |

## 2. Requirement-specific decisions

### Documents and compliance

| ID | Req. | Question | Recommendation | Blocks | Status |
|---|---|---|---|---|---|
| BD-15 | TW-001 | Should the main search box also match owner names, or only the dedicated "Owner" field? Include owners of type agency, user or attendance? Include documents of soft-deleted owners? | Main box matches document fields **and** owner full name (server-side); employees and applicants only; exclude deleted owners | Phase 2 | **Approved** (Phase 2 authorization, 2026-12-04): owner first name, surname and full name of employees, applicants and candidates; soft-deleted owners excluded; server-side across all pages. Verbatim text `41` §1; implemented `38` |
| BD-16 | TW-001, TW-014 | Should search ignore diacritics (Slovak, German, Turkish names)? This needs the PostgreSQL `unaccent` extension (a migration). | Not in the first pass; revisit if users report misses | Phase 2 | **Approved** (Phase 2 authorization, 2026-12-04): case-insensitive, trimmed, repeated whitespace collapsed, partial match; accent / diacritic matching deferred; no extension, migration or new search infrastructure. Verbatim text `41` §1; implemented `38` |
| BD-17 | TW-002 | Should the current "Applicant" option be narrowed to leads, with a separate "Candidate" option added? Add Agency, User or Attendance options? | "Applicant" = lead tier, "Candidate" = candidate tier; no other new options | Phase 3 | **Approved** (Phase 2 authorization, 2026-12-04): Applicant = applicants not classified as candidates; Candidate = applicants classified as candidates (existing tier); no new entity type or duplicate records. Verbatim text `41` §1; implemented `38` |
| BD-18 | TW-003 | Should the return context survive a page refresh or shared link (URL parameter), or only in-session (router state)? Which profiles (Employee, Applicant, Candidate, Attendance)? Should list filters be preserved? | URL parameter validated against `/dashboard/*`; Employee, Applicant and Candidate profiles; filters preserved later | Phase 3 | **Approved** (Phase 2 authorization, 2026-12-04): preserve origin page, profile, tab, search, filters and pagination; survive refresh where reasonably possible; validated internal return destinations only. Verbatim text `41` §1; implemented `38` |
| BD-19 | TW-004 | Side-by-side or modal preview? Mobile layout? Allow replacing the file from the edit page? | Side-by-side on desktop, collapsible on mobile; file replacement stays in Renew; authenticated proxy | Phase 3 | **Approved** (Phase 2 authorization, 2026-12-04): side-by-side preview on desktop, collapsible on mobile, protected-file API, file replacement stays in Renew. Verbatim text `41` §1; implemented `38` |
| BD-20 | TW-005 | Which sources define "mandatory" (current stage, earlier stages, job ad, job type, `DocumentType.required`)? Do REJECTED or EXPIRED documents count as missing, and does PENDING count as present? Which procurement states exist and who may set them? Should missing documents create alerts or notifications? | One resolver: the union of the current workflow stage's required documents and the job ad / job type. VERIFIED (and not expired) = satisfied, PENDING = "in review", everything else = missing (red). Procurement states REQUESTED / APPLIED / IN_PROGRESS / RECEIVED / CANCELLED. | Phase 3 | Open |
| BD-21 | TW-006 | Which document type(s) count as termination documents? Do they require approval? Should manual contracts without a file show as a missing document? Surface work-history attachments too? | A dedicated "Contract termination" type; approval as for other documents; yes to the missing-file indicator | Phase 2/3 | **Approved 2026-12-05 (Phase 3 decision 1.2; `46` §2)**: contract and termination documents are independent records. The contract-history reference to the termination document needs a schema change and is pending its own approval (`46` §6.2). Retention and the other sub-questions stay open |
| BD-22 | TW-007 | Is a document valid through the end of its expiry date, and in which time zone? Count documents of soft-deleted owners? Include vehicle documents? Count REJECTED expired documents? | Valid through the end of the day in Europe/Bratislava; exclude archived documents and deleted owners; vehicles separate; count REJECTED | Phase 2 | **Approved** (Phase 2 authorization, 2026-12-04): valid through the whole expiry day in Europe/Bratislava; expired only after it; archived, soft-deleted and deleted-owner documents excluded; vehicle documents separate. Verbatim text `41` §1; implemented `38` |
| BD-23 | TW-008 | Retention rules per document type and jurisdiction, legal hold, who may hard-delete, whether archived documents may be deleted directly, and whether restoring a superseded original re-archives the renewal | No hard deletion until a retention policy is defined; restore only by authorized roles with an audit row | Phase 3 | **Approved 2026-12-05 (Phase 3 decision 1.3; `46` §3)**: view and restore archived documents. Retention periods, legal holds and permanent destruction stay **pending** |
| BD-24 | TW-009 | Who may revert an approval (System Admin, HR Manager, the original approver), within what time window? Is REJECTED revertible? Does a revert reopen alerts or roll back workflow auto-advance? Should a dedicated `documents:revert-verification` permission exist? | New permission (HR Manager and tenant administrator); reason mandatory; no time window; workflow auto-advance is **not** rolled back automatically (it is flagged for manual review) | Phase 3 | **Approved** (Phase 2 authorization, 2026-12-04): independent permission `documents:revert-verification`; VERIFIED / REJECTED → PENDING with a mandatory reason, audit, compliance recalculation, no automatic workflow rollback. Verbatim text `41` §1; implemented `38` |

### Employees and applicants

| ID | Req. | Question | Recommendation | Blocks | Status |
|---|---|---|---|---|---|
| BD-25 | TW-010 | Does "All Tenants" apply to non-platform multi-tenant members (see BD-05)? Should Clear/Reset return to Active or to All? Should KPI cards follow the filters? Persist the last-used filter? | Reset → Active; KPI cards stay global; no persistence in the first pass | Phase 2 | **Approved** (Phase 2 authorization, 2026-12-04): default status Active, tenant All authorized tenants; Reset restores both; KPIs follow the filters. Verbatim text `41` §1; implemented `38` |
| BD-26 | TW-011 | Keep ON_LEAVE, ONBOARDING and PENDING in the filter? How do users find INACTIVE employees (only via "All")? Apply the same list to the Employee Document Explorer? May the Edit form still set INACTIVE? | Keep ON_LEAVE, ONBOARDING and PENDING; INACTIVE only via "All"; same list in the Explorer; Edit form unchanged | Phase 2 | **Approved** (Phase 2 authorization, 2026-12-04): filter offers All, Active, On Leave, Onboarding, Pending, Terminated; Inactive and Suspended not offered; enum values kept; invalid values rejected. Verbatim text `41` §1; implemented `38` |
| BD-27 | TW-012 | Remove the emergency section from the initial application, or make it optional? Also relax the staff "Add Applicant" form? At which stage must it become mandatory (candidate, conversion, onboarding, first contract)? | Hide it on the public form, optional on the staff form; required at conversion to employee | Phase 2 | **Approved** (Phase 2 authorization, 2026-12-04): hidden on the public form, optional for staff, required (complete) before conversion to employee. Verbatim text `41` §1; implemented `38` |
| BD-28 | TW-013 | Should job categories become tenant-scoped (they are global today)? Backfill existing employees from their applicant record? Multi-select filter? A "No category" option? Reconcile `JobAd.category` (free text) with `JobType`? | Keep global; run the backfill after a dry-run; single-select plus "No category"; reconcile later | Phase 2 | **Approved 2026-12-05 (Phase 3 decision 1.4; `46` §4)**: job-category filter with No Category, server-side. Tenant-scoped categories, historical backfill and BD-48 stay **pending** |
| BD-29 | TW-014 | Should search also cover employee number, phone and nationality? Order results by relevance? | Include employee number and email (as today); no relevance ordering | Phase 2 | **Approved** (Phase 2 authorization, 2026-12-04): first name, surname, full name, partial match, employee number, e-mail and existing fields. Verbatim text `41` §1; implemented `38` |

### Workflow, notes and appointments

| ID | Req. | Question | Recommendation | Blocks | Status |
|---|---|---|---|---|---|
| BD-30 | TW-015 | Which page is the "main workflow page": the board `/workflows/:id`, the stage page, or the list? How many notes? Include profile notes and earlier-stage notes? What does `isPrivate` mean (author only, or internal vs agency)? | The board; 3 latest notes plus "view all"; include all stages; private = author and tenant administrators | Phase 4 | Open. Phase 1.2 keeps the existing per-path private-note behaviour (probe `BD30-PRIVATE-NOTE-VISIBILITY`, `30` §4) |
| BD-31 | TW-016 | Does required-document completeness mean "uploaded" or "verified"? May users skip stages or move backwards? Is "approval not required" defined by the flag or by having approvers? Who may complete a stage (the responsible user only, or any write role)? Is the legacy employee workflow in scope? | Verified; no skipping from the main page (backward moves stay on the profile page); the flag is authoritative and approvers without the flag are rejected at save; any write role; legacy employee workflow out of scope | Phase 4 | Open. Unchanged in Phase 1.2 (probe `BD31-REQUIRES-APPROVAL-NO-APPROVERS`) |
| BD-32 | TW-017 | One note store or a federated view? Stage-tagging of notes created on the profile? Who sees private notes? Edit window and rights? Surface approval notes as notes? | Single store (`ProfileNote` with optional source stage/progress), additive migration with an idempotent backfill | Phase 4 | Open. No author rule was introduced for stage or profile notes (probe `BD32-NOTE-AUTHOR`) |
| BD-33 | TW-018 | Move notes on conversion, or federate them? Who may see pre-hire notes on the employee profile (for example medical or legal categories)? Rehire and recycle-bin restore in scope? | Move (re-link, never delete) inside the conversion transaction; category-based visibility later | Phase 4 | Open |
| BD-34 | TW-019 | Recurrence? Multiple assignees? Time zone? Email or in-app only? Overdue escalation? | One assignee, no recurrence, Europe/Bratislava, in-app plus email according to preferences, no escalation in v1 | Phase 6 | **Approved 2026-12-05** (Phase 6; `66` §1.1); implemented and verified (`63`, `61`) |
| BD-35 | TW-020 | Calendar view needed? Link appointments to workflow stages? Employees too? ICS/email invites? Relation to the existing `Visa.appointmentDate`? | List view, candidates and employees, no ICS in v1; keep the Visa field read-only and show it alongside | Phase 6 | **Approved 2026-12-05** (`66` §1.2); implemented and verified (`63`, `61`). Final type catalogue and agency-role access pending |

### Notifications

| ID | Req. | Question | Recommendation | Blocks | Status |
|---|---|---|---|---|---|
| BD-36 | TW-021 | Which events are "applicable" (scheduled reminders only, or event-driven ones too; email only, or in-app too)? Suppress or defer? Which time zone (tenant, recipient, or Europe/Bratislava)? Public holidays? Monday send hour? Exempt events (security, transactional, maintenance)? Per tenant or platform-wide? Who may change it? | Defer scheduled and digest emails to Monday 08:00 Europe/Bratislava; in-app rows still created; transactional and security emails exempt; platform-wide setting; holidays later | Phase 5 | **Approved** 2026-12-05 (Phase 5; Arabic wording in `58` §1.1). Implemented: `56` §3 |
| BD-37 | TW-022 | Intervals global, per tenant, or per document type (and precedence over `renewalPeriodDays`)? Maximum number of tiers and allowed range? Post-expiry repeats? Who is an "authorized admin"? Contract tiers configurable too? | Global default plus an optional per-document-type override; at most 6 tiers between 1 and 365 days; PlatformAdmin and tenant administrator (per BD-01) | Phase 5 | **Approved** 2026-12-05 (Phase 5; `58` §1.2). Implemented: `56` §4. Editing is PlatformAdmin-only (BD-48), not the tenant administrator recommended here |
| BD-38 | TW-023 | Should muting suppress only notifications, or also compliance alerts and dashboard counts? Auto-expiry of a mute (for example until the next renewal)? Who may mute, and is a reason mandatory? On archive, auto-resolve open alerts and dismiss unread notifications? Treat `DocumentType.trackExpiry=false` as a type-level mute? | Notifications only; the mute clears on renewal; HR Manager and up, with a mandatory reason; archiving resolves alerts; honour `trackExpiry` | Phase 5 | **Approved** 2026-12-05 (Phase 5; `58` §1.3). Implemented: `56` §5. Muting does **not** hide the document from counters or compliance (alerts stay open); archiving resolves open alerts |

### Attendance and transactions

| ID | Req. | Question | Recommendation | Blocks | Status |
|---|---|---|---|---|---|
| BD-39 | TW-026 | Does TW-026 mean finance transactions in bulk, attendance leave types in bulk, or both? | **Must be answered first.** The implementer's reading: non-attendance **finance** transactions (deductions, bonuses, advances) for many employees at once. | Phase 6 | **Approved 2026-12-05** (`66` §1.3); implemented with existing types (`64`). Bonuses not representable in the current model: pending |
| BD-40 | TW-026 | All-or-nothing, or partial success with a per-row report? Which entity types? Where is the selection made? Same amount for everyone, or per row (CSV)? | All-or-nothing transaction with a preview; employees only; selection from the employee list; same amount, CSV later | Phase 6 | **Approved 2026-12-05** (`66` §1.4); implemented and verified (`64`, `61`). CSV import pending |
| BD-41 | TW-026 | Should finance transactions respect attendance payroll locks or get their own period lock? Should legacy global attendance locks block writes again? Should transaction types become tenant-scoped? | Respect the payroll lock for the same month; per-employee lock model kept; types stay global for now | Phase 6 | **Partially approved 2026-12-05 as BD-41-A (Phase 3 decision 1.5; `46` §5)**: tenant-isolated payroll locks and the SEC-35 migration (local only). Finance locks, historical global/NULL-tenant semantics, tenant-wide lock enforcement and production remediation stay **pending**. **BD-41-B** (Phase 4) and **BD-41-C** (Phase 6, `66` §1.5: financial mutations respect the employee and tenant-wide payroll locks) are further partial approvals. Historical global-lock semantics stay pending |
| BD-42 | TW-026 | New permission `finance:bulk-create`, or reuse `finance:create`? Notifications for a bulk run? Remove or fix the unused `POST /attendance/bulk`? Skip public holidays in bulk-apply? | New permission; one summary audit row and no notification; fix `POST /attendance/bulk` validation (keep the endpoint); holidays later | Phase 2 (bulk fix) / 6 | **Approved 2026-12-05** (`66` §1.6); implemented and verified (`64`, `61`). Default role grant pending |

## 3. Decision log

| Date | ID | Decision | Decided by | Notes |
|---|---|---|---|---|
| (Phase 1.1-A) | BD-11 | One-time forced re-login approved; execution only at a future authorised deployment | Product owner | `18` §2 |
| (Phase 1.1-A) | BD-43 | Session model option A approved | Product owner | `18` §8 |
| 2026-12-04 | BD-01 | System Admin is a tenant administrator; platform authority only from PlatformAdmin with levels | Product owner | Phase 1.2 authorization; `31` §1 |
| 2026-12-04 | BD-03 | No implicit master tenant | Product owner | `31` §2 |
| 2026-12-04 | BD-05 | "All Tenants" = authorised tenants, server-derived; selection narrows only | Product owner | `31` §3 |
| 2026-12-04 | BD-10 | Employee sharing does not imply document sharing | Product owner | `31` §4 |
| 2026-12-04 | BD-46 | Personal images are private | Product owner | `32` |
| 2026-12-07 | PD-REV082-01 | Refuse global permission changes / change sets that remove a company's last authorized administrator; no automatic restore; recovery of companies without an administrator pending; local implementation and tests only | Product owner | `87` §1 (verbatim Arabic); `88` |
| 2026-12-07 | P7B-READ-ONLY | Phase 7B read-only operational assessment per `74`; sanitized reports and proposals only; backup restore and migration rehearsal on a restored copy excluded | Product owner | `87` §2 (verbatim Arabic); `89` – `94` (executed: BLOCKED, no read-only access provided) |
| 2026-12-04 | BD-47 | No confidential storage locators in responses | Product owner | `32` |
| 2026-12-19 | PHASE2A-PD-1 / PD-2 / PD-4 (PD-3 withdrawn) | PD-1 = A plus independent platform financial review; PD-2 = B; PD-4 = B; BD-10 preserved | Product owner | `08` §5.1; `107` |

The six approvals of 2026-12-04 **do not** authorise deployment, any production change, the migration of production files or a database backfill. BD-02, BD-06, BD-07, BD-08, BD-09, BD-44 and BD-45 remain pending, as do every other open entry above.

**BD-43 (session model, introduced in `14` §6): Approved** in the Phase 1.1-A authorization. Option A keeps one stored refresh credential per user with no schema change. Its limitations are in `18` §8.

### Added in Phase 1.1-B (Package A, authentication corrections; see `19`)

| ID | Req. | Question | Recommendation | Blocks | Status |
|---|---|---|---|---|---|
| BD-44 | Security (REV-023) | Production rate limiting: is the API behind a proxy/load balancer whose client address must be trusted (`trust proxy`), and should the throttler use a store shared by all instances? Only then can endpoint-specific per-IP limits for login, 2FA, password reset and refresh be tightened safely. | Verify the platform's proxy chain and set `trust proxy` to exactly that; add a shared throttler store; then add per-endpoint limits (for example login 10/min, 2FA verify 10/min, 2FA resend 3/min, forgot/reset password 5/min per client address). Until then only the per-account controls of Phase 1.1-B apply. | Production deployment (operations) | Open |
| BD-45 | Security (SEC-01/SEC-12) | Users whose agency has no tenant (legacy, pre-backfill) still receive a session without a tenant. Should such sessions be refused, and should the remaining agencies be assigned to tenants first? | Run the read-only count (`19` §6) in production; assign the remaining agencies through the existing backfill procedure; then refuse unscoped sessions (a one-line change in `session-scope.ts`). | Phase 1.1-C or later | Open |

### Added in Phase 1.1-C (private storage; see `23`, `24`)

| ID | Req. | Question | Recommendation | Blocks | Status |
|---|---|---|---|---|---|
| BD-46 | Security (SEC-16) | Profile photos and user avatars are personal data but are rendered with plain `<img>` tags, which cannot carry the Bearer session. Should they become private (served by an authorised image route with a short-lived, image-only token or cookie), or stay public-read with unguessable keys? | Make them private in a follow-up slice: an authorised image route plus a short-lived, purpose-bound image token; convert historical photos with the procedure of `24` §5. Until decided they stay public-read and statically served (`BD46-PERSONAL-IMAGE-STATIC` observes it). | Closing SEC-16 | **Decided 2026-12-04 (product owner, Phase 1.2 authorization).** Personal images (employee, applicant, candidate photos, avatars, draft photos, historical paths) are private, served by authenticated retrieval with placeholders; only logos and branding are public; no production ACL change. Implemented (`32`). The historical production conversion stays a separately authorised operation |
| BD-47 | Security (SEC-16) | Authorised document API responses still contain `fileUrl` (the stored locator). Before historical objects are converted, that string is a working public URL. Remove the field from responses (breaking for external clients that read it), or keep it until conversion? | Remove it (or replace it with a boolean `hasFile`) in the same release as the historical conversion; the SPA no longer uses it for confidential files. | Closing SEC-16; historical conversion (`24` §5) | **Decided 2026-12-04 (product owner, Phase 1.2 authorization).** No `fileUrl` / `photoUrl` / `avatarUrl` in responses; `hasFile` / `hasPhoto` / `hasAvatar` instead; database fields kept; nested relations, exports, audit payloads and errors included; public logos kept. Implemented (`32`) |

### Phase 1.3 status (see `33` – `37`)

The Phase 1.3 authorization used only the approved decisions BD-01, BD-03, BD-05, BD-10, BD-11, BD-43, BD-46 and BD-47. **Every other decision above remains pending**, in particular BD-02, BD-06, BD-07, BD-08, BD-09, BD-31, BD-42, BD-44 and BD-45. BD-44 and BD-45 are documented with recommendations in `36` §4; they are not approved. The suite records the pending decisions as OBSERVED probes (`35` §2).

| ID | Req. | Question | Recommendation | Blocks | Status |
|---|---|---|---|---|---|
| BD-48 | Security (SEC-21, found in Phase 1.3) | Global job types, document types and notification rules (no tenant) can be created and edited by **tenant** HR Managers, so one tenant changes configuration every tenant sees. Should global configuration be platform-only, with tenant-specific overrides as a feature? | Make global configuration platform-only (`@PlatformOnly('OPERATOR')`) and plan tenant overrides as a functional item; until then the risk is documented (`36` §4) | SEC-21 full closure; TW-005, TW-022 configuration design | **Approved** 2026-12-05 (Phase 5; `58` §1.4): global document types, job categories, notification rules and reminder intervals are PlatformAdmin-only (`56` §9). Production configuration ownership stays a release-gate item |

### Phase 2 status (see `38` – `41`)

The Phase 2 authorization (2026-12-04) **approved BD-15, BD-16, BD-17, BD-18, BD-19, BD-22, BD-24, BD-25, BD-26, BD-27 and BD-29**; their exact wording is in `41` §1 and their implementation in `38`. BD-01, BD-03, BD-05, BD-10, BD-11, BD-43, BD-46 and BD-47 remain binding. **No other decision was approved**: BD-02, BD-07, BD-09, BD-14, BD-44, BD-45 and BD-48 stay pending as release gates, and every other functional decision (BD-04, BD-06, BD-08, BD-12, BD-13, BD-20, BD-21, BD-23, BD-28, BD-30 – BD-42) stays open.

Decisions surfaced by Phase 2 (proposals for the product owner, not decided):

| Topic | Question | Found in | Recommendation |
|---|---|---|---|
| Dashboard aggregation (TW-007, BD-05) | Should the dashboard show document counters aggregated over all authorized tenants for a multi-tenant user while the other dashboard counters stay per tenant, or should the whole dashboard gain an aggregate mode? | `38` §4 (the one TW-007 criterion not delivered) | An explicit "All my tenants" mode on the dashboard limited to the counters that are aggregate-safe (documents first), with a visible scope label |
| Attendance payroll locks (SEC-35, BD-41) | Are locks per tenant, per employee or global? Who may see who locked a period? | `40` §8 | Tenant-scoped locks (employee locks inside the caller's tenant); no cross-tenant locker identity; decide together with BD-41 and the B4 index migration |
| Candidate conversion without nationality | Convert with an empty value, ask for it, or refuse with a message? | `38` §3 (pre-existing 500) | Ask for it in the conversion dialog, like the emergency contact |


### Phase 3 status (see `42` – `47`)

The Phase 3 authorization (2026-12-05, review decision CONDITIONAL GO) approved **five decisions**. Their exact wording is in `46` §1–§5 and their implementation in `42` and `46` §6:

| Decision | Register entry | Status |
|---|---|---|
| 1.1 Dashboard: authorized document-counter aggregation | Phase 2 proposal "Dashboard aggregation (TW-007, BD-05)" above | **Approved**, implemented (`45` §3) |
| 1.2 Contract and termination documents are independent records | BD-21 | **Approved**, implemented; the contract-history link is blocked pending schema approval |
| 1.3 View and restore archived documents | BD-23 | **Approved**, implemented; retention and destruction stay pending |
| 1.4 Employee job-category filter | BD-28 | **Approved**, implemented; no backfill |
| 1.5 Tenant-isolated payroll locks | BD-41 → **BD-41-A** | **Partial approval only.** The SEC-35 schema and index correction is the only authorized migration, and only for local, isolated, synthetic validation. The rest of BD-41 stays pending |

The Phase 2 proposal "Attendance payroll locks (SEC-35, BD-41)" above is answered by BD-41-A for the isolation part only. The proposal "Candidate conversion without nationality" stays **pending** (REV-054): Phase 3 recorded the failure and proposed a design in `42` §6.2, without changing the behaviour.

Every other decision stays pending. That includes the release gates BD-02, BD-07, BD-09, BD-14, BD-44, BD-45 and BD-48; BD-06, BD-08, BD-20, BD-30 – BD-40, BD-42; and the remaining parts of BD-21, BD-23, BD-28 and BD-41 named above. No production operation has been authorized.

Decisions surfaced by Phase 3 (proposals for the product owner, not decided):

| Topic | Question | Found in | Recommendation |
|---|---|---|---|
| Termination-document reference (TW-006, BD-21) | May `employment_contracts` gain a nullable `terminationDocumentId` column so the contract history shows the termination document? | `46` §6.2, `42` §3.1 | Approve the additive column (proposal SQL in `46` §6.2) |
| Tenant-wide payroll lock records (BD-41) | Should a tenant-wide lock record block every employee of that tenant in the month? Today it is stored but does not block entries | `44` §4, `46` §5 | Decide together with the historical global-lock semantics |
| Archived documents and stage requirements (TW-005, BD-20) | Should an archived document still satisfy a workflow stage requirement? Today it does | `42` §7 | Decide with BD-20 / BD-31 before TW-005 |

### Phase 4 status (see `48` – `53`)

The Phase 4 authorization (2026-12-05, review decision CONDITIONAL GO) approved **ten decisions**. Their wording is recorded in `53` exactly as received. The authorization was in English only, so **no Arabic wording is recorded**: none was supplied, and none was invented.

| Decision | Register entry | Status |
|---|---|---|
| 1.1 TW-006-SCHEMA: optional `terminationDocumentId` | Phase 3 proposal "Termination-document reference" above | **Approved**, implemented and verified; migration validated locally only; production migration and historical linking **not authorized** |
| 1.2 REV-054: nationality mandatory at conversion, atomic conversion | Phase 2 proposal "Candidate conversion without nationality" above | **Approved**, implemented and verified. **For confirmation:** a missing date of birth is also refused now, because the old placeholder date is no longer invented (`53` 1.2) |
| 1.3 BD-41-B: tenant-wide lock enforcement | Phase 3 proposal "Tenant-wide payroll lock records" above; BD-41 | **Partial approval**, implemented and verified. Still pending: historical global-lock semantics and attribution, finance and payroll locks, separate finance lock records |
| 1.4 BD-06: shared and tenant-owned templates | BD-06 | **Approved**, verified |
| 1.5 BD-20: required documents | BD-20; Phase 3 proposal "Archived documents and stage requirements" above (answered: an archived document never satisfies) | **Approved**, implemented and verified |
| 1.6 BD-30: notes on the board | BD-30 | **Approved**, implemented and verified |
| 1.7 BD-31: stage transitions | BD-31 | **Approved** for the stated rules, implemented and verified. Backward transitions, reopening and other legacy semantics stay **pending** |
| 1.8 BD-32: unified notes store | BD-32 | **Approved**, implemented; migration and backfill validated locally only; production application **not authorized** |
| 1.9 BD-33: notes preserved through conversion | BD-33 | **Approved**, implemented and verified |
| 1.10 TW-005-SCHEMA: procurement persistence | TW-005 | **Approved**, implemented; migration validated locally only. **Procurement transition rules and notification policies are not approved** and are not implemented |

Still pending:
- the release gates BD-02, BD-07, BD-09, BD-14, BD-44, BD-45 and BD-48;
- BD-08, BD-34 – BD-40 and BD-42;
- the remainder of BD-41 and of BD-31;
- procurement rules and notifications;
- document retention (BD-23 remainder).

No production operation has been authorized.

Decisions surfaced by Phase 4 (proposals for the product owner, not decided):

| Topic | Question | Found in | Recommendation |
|---|---|---|---|
| Date of birth at conversion | Confirm that a candidate without a date of birth must be refused at conversion (the old placeholder `1990-01-01` is gone) | `53` 1.2, `51` §4.2 | Confirm; ask for it in the conversion dialog like nationality |
| Procurement transitions and notifications | Which state changes are allowed (for example `CANCELLED` → `APPLIED`), and who is notified? | `50` §2 | Decide before procurement is used operationally; until then any approved state can be recorded and nobody is notified |
| Required-document lists by name | Job types and job ads list required documents by **name**, so a renamed document type becomes "unresolved" (shown red) | `50` §5 | Approve a later migration to type ids, or a rename guard |
| Board Advance dialog | The board's Advance dialog has no opener (dead code) | `48` §10 | Remove it, or define an advance action on the board |

### Phase 5 status (see `54` – `59`)

The Phase 5 authorization (2026-12-05, review decision CONDITIONAL GO, reviewed head `7f7b24e`) approved **eight decisions**. The product owner's original wording is **Arabic** and is recorded verbatim in `58` §1; the English implementation interpretation is in `58` §2. Where they differ, the Arabic text prevails.

| Decision | Register entry | Status |
|---|---|---|
| BD-36 weekend notification policy | BD-36 | **Approved**, implemented and verified (`56` §3; tests `P5-OUTBOX-WEEKEND-01`, `P5-DIGEST-WEEKEND-01`; NC-09) |
| BD-37 configurable expiry intervals | BD-37 | **Approved**, implemented and verified (`56` §4; P5BR-09 – 12) |
| BD-38 per-document notification controls | BD-38 | **Approved**, implemented and verified (`56` §5; P5BR-01 – 05) |
| BD-48 global configuration authority | BD-48 | **Approved** for code, implemented and verified (`56` §9; NC-14). Operational ownership of production configuration stays a release-gate item |
| P5-NOTIFICATION-SCHEMA | — | **Approved**; three migrations validated **locally only** (`57`). Production application not authorized |
| P4-DOB (confirms the Phase 4 proposal "Date of birth at conversion") | Phase 4 proposal above | **Approved**, implemented and verified |
| P4-DOCUMENT-TYPE-ID (answers "Required-document lists by name") | Phase 4 proposal above | **Approved**: `documentTypeId` canonical, names compatible and reported. The stable-reference migration is a **proposal only** (`57` §6), not authorized |
| P4-ADVANCE-DIALOG (answers "Board Advance dialog") | Phase 4 proposal above | **Approved**; the dialog was removed |

Still pending: tenant-scoped notification rules and intervals; public holidays and quiet hours; BD-02, BD-07, BD-08, BD-09, BD-14, BD-44, BD-45; BD-34, BD-35, BD-39, BD-40, BD-42; the remainders of BD-31 and BD-41; procurement rules and notifications; retention (BD-23 remainder); the stable document-type-reference migration.

Proposals surfaced by Phase 5 (not decided):

| Topic | Question | Found in | Recommendation |
|---|---|---|---|
| Localized API errors (F-1) | `apiFetch` drops the server's error `code` and `params`, so the six-language error catalogue (`errors.json`) is never used for API errors and the server's English message is shown (pre-existing since the imported snapshot) | `55` §4 | Pass `code` / `params` through in `apiFetch`; app-wide behaviour change, so approve and test it separately |
| Ledger retention | Dedup ledger rows are never deleted | `59` §4 | Decide a retention rule (for example rows of documents deleted more than N months ago) |
| Contract and pipeline deadline dedup (R-3) | Their notification probes still have the pre-Phase-5 pattern | `54` §1 I-10 | Move them onto the ledger in a later phase |
| Ledger catch-up at deployment (R-1) | One possible repeat reminder per document after the first deployment | `56` §6 | Accept, or authorize a ledger backfill |

### Phase 6 status (see `60` – `67`)

The Phase 6 authorization (2026-12-05, CONDITIONAL GO, reviewed head `799b3cc`) approved **eleven decisions**. The product owner's wording is **Arabic** and is recorded verbatim in `66` §1; the English interpretation is in `66` §2. Where they differ, the Arabic text prevails.

| Decision | Register entry | Status |
|---|---|---|
| BD-34 note reminders | BD-34 | **Approved**, implemented and verified (`63` Part C; test 50; NC-23; P6BR-01 – 04) |
| BD-35 appointments | BD-35 | **Approved**, implemented and verified (`63` Part D; test 51; NC-24; P6BR-05 – 09) |
| BD-39 bulk transaction scope | BD-39 | **Approved**; implemented with the existing transaction types (`64`). Bonuses are not representable in the current model (pending, below) |
| BD-40 atomic bulk transactions | BD-40 | **Approved**, implemented and verified (`64`; test 52; NC-26, NC-27; P6BR-10 – 13) |
| BD-41-C finance and payroll locks | BD-41 | **Partial approval of BD-41**, implemented and verified (`64` §8; NC-28, NC-29; P6BR-13). Historical global-lock semantics stay pending |
| BD-42 bulk authorization, audit, attendance/bulk | BD-42 | **Approved**, implemented and verified (`64`; tests 52 and 08; NC-25; P6BR-14) |
| P6-SCHEMA | — | **Approved**; three migrations validated **locally only** (`65`) |
| P6-DOCUMENT-TYPE-SCHEMA | Phase 4 proposal "Required-document lists by name" | **Approved**; migration validated locally only; reconciliation tool local-only (`65`; test 49; NC-22; P6BR-16) |
| P6-LOCALIZED-ERRORS | Phase 5 proposal "Localized API errors (F-1)" | **Approved**, implemented and verified (`60` §2; 175-check script; P6BR-03, P6BR-15) |
| P6-DIGEST-POLICY | — | **Approved**, implemented and verified (`62`; test 48; NC-16 – NC-18, NC-20, NC-30) |
| P6-NOTIFICATION-SCHEMA | Phase 5 proposal "Contract and pipeline deadline dedup (R-3)" | **Approved**; migration validated locally only (`65`); R-3 implemented and verified (`62` §2.7) |

Production application of every Phase 3 – 6 migration remains **not authorized** (`67` §G, proposal only).

Still pending: BD-02, BD-07, BD-08, BD-09, BD-14, BD-44, BD-45; the remainders of BD-31 and BD-41 (historical global locks); tenant-scoped notification rules and intervals; public holidays and quiet hours; procurement rules and notifications; backward workflow transitions; retention, legal holds and physical destruction (BD-23 remainder); recurring reminders; external calendar synchronization; CSV bulk financial import; ledger retention; the R-1 ledger catch-up.

Questions raised by Phase 6 (not decided; `66` §3):

| Topic | Question | Found in | Recommendation |
|---|---|---|---|
| Bonus transactions | The finance model has no type or record semantics for an amount owed to the employee | `64` §1, §12 | Decide whether bonuses belong to this module and with which sign and status rules |
| Payroll-exempt transaction types | All employee records are treated as payroll-affecting (no per-type classification) | `64` §1 | Keep, or approve a per-type flag |
| Default grant of `finance:bulk-create` | Granted to no role by default (tenant System Admin holds every permission) | `64` §3 | Decide per role |
| Aggregate bulk-finance notification | No notification is sent for a batch | `64` §9 | Decide recipients, if any |
| Appointment type catalogue | The shipped list is a provisional allowlist | `63` | Approve the final list |
| Appointment access for agency-side roles | Agency User and Agency Manager have no appointment capability | `63` | Decide |
| Automatic appointment reminder offset | Only an explicitly entered reminder time is supported | `63` | Decide a default offset, if any |
| Historical migration chain (MIG-01) | A fresh database cannot be built from the historical migration chain alone (Mode A fails at `profile_notes`) | `61` §9, `67` §A | Authorize the repair in Phase 7 |
| Restore script ACL (RR-01) | `backend/scripts/dr/spaces-sync.mjs` re-uploads restored objects as `public-read` | `67`, `04` | Fix before any restore is used on confidential storage (release blocker) |

### Phase 7A status (see `68` – `77`)

The Phase 7A authorization (2026-12-05, CONDITIONAL GO, engineering only, reviewed head `eff19b7`) approved **nine decisions**. The product owner's wording is **Arabic** and is recorded verbatim below and in `77`, which also gives the full interpretation, what was implemented and what each approval does not cover. Where the Arabic and the English differ, the Arabic text prevails.

| # | Decision | Arabic text (verbatim) | English interpretation | Status |
|---|---|---|---|---|
| 1.1 | P7A | السماح بإصلاح RR-01 وL-1 وREV-072 إلى REV-077، واستكمال الاختبارات وإزالة موانع الإصدار البرمجية، محليًا وعلى الفرع المعزول فقط. | Fix RR-01, L-1 and REV-072 – REV-077, complete the tests and remove the engineering release blockers, locally and on the isolated branch only | **Approved**; implemented and verified locally (`68`, `70`, `71` §3) |
| 1.2 | P7-MIG-01 | اعتماد مسار Baseline Migration مدروس، وترحيل تعديلات المخطط التاريخية إلى مسار مضبوط، مع عدم تعديل الترحيلات المطبقة سابقًا أو حذف البيانات أو تزوير سجل الترحيلات. الاختبار محلي فقط. | A considered baseline-migration path; move the historical schema changes into a controlled path; no change to applied migrations, no data deletion, no falsified history; local testing only | **Approved**; implemented and verified locally (`69`). Production history unknown → Phase 7B |
| 1.3 | BD-14 | إعادة تدقيق التبعيات ومعالجة الثغرات باستخدام أقل تحديثات متوافقة ممكنة، والسماح بتعديل package manifests وlockfiles ضمن هذا النطاق. التحديثات الرئيسية غير المتوافقة تحتاج موافقة منفصلة. | Re-audit dependencies and fix vulnerabilities with the smallest compatible updates; manifests and lockfiles may change within that scope; incompatible major upgrades need separate approval | **Approved**; PARTIALLY_REMEDIATED (`71` §1): residuals need major upgrades |
| 1.4 | BD-07 | عند وجود شرط دور وشرط صلاحية معًا يجب تحقيق الشرطين. إلغاء الصلاحية يجب أن يكون مؤثرًا فعليًا، ولا يجوز لاسم System Admin تجاوز الصلاحيات الحساسة. توثيق أي استثناء قائم يحتاج قرارًا منفصلًا. | Role AND permission when both are declared; revocation takes effect; the System Admin name bypasses no sensitive permission; any remaining exception needs its own decision | **Approved**; implemented and verified (`71` §2.1). Exceptions found are listed below |
| 1.5 | BD-08 | إشعارات المنصة العامة تُرسل للمستلمين المخولين. أما الإشعارات التي تحتوي على بيانات شركة فتتطلب عضوية وصلاحية مناسبة في الشركة أو تفويضًا صريحًا ومحددًا للوصول إلى بياناتها، دون وصول شامل تلقائي. | Platform notifications go to authorized recipients; company-data notifications need membership and the matching permission in that company, or an explicit, specific delegation; no automatic blanket access | **Approved**; implemented and verified (`71` §2.3). No delegation mechanism exists, so none is granted |
| 1.6 | BD-45 | منع المستخدم غير المخول بصلاحيات المنصة من الدخول إلى وظائف الشركات دون ارتباط مصرح به. إعداد تقرير للحسابات والوكالات القديمة غير المرتبطة بشركة، دون حذفها أو ربطها تلقائيًا أو تعديل الإنتاج. | Deny company functions to non-platform users without an authorized association; report legacy unlinked accounts and agencies without deleting, linking or touching production | **Approved**; implemented and verified (`71` §2.2); production report → Phase 7B (`74` item 10) |
| 1.7 | P7-FINANCE-PERMISSION | اشتراط finance:bulk-create صراحةً لكل منفذ للمعاملات الجماعية، بما في ذلك مدير الشركة. لا منح تلقائي للصلاحية أو مزامنتها على الإنتاج دون موافقة. | `finance:bulk-create` is required explicitly from every bulk actor, the company administrator included; no automatic grant and no production synchronization without approval | **Approved**; implemented and verified (REV-074; `P7A-REV074-SYSADMIN-BULK-01`, P6BR-14, P7ABR-04) |
| 1.8 | P7-FINANCE-SCOPE | اعتماد المعاملات الجماعية للأنواع التي يدعمها النموذج المالي الحالي، واعتبار جميع معاملات الموظفين الحالية مؤثرة على الرواتب. تأجيل المكافآت المستحقة للموظف وأي أنواع معفاة من الأقفال إلى تطوير مستقل. | Bulk transactions for the types the current financial model supports; every current employee transaction is payroll-affecting; bonuses owed to employees and lock-exempt types are deferred to separate development | **Approved**; implemented (`64`, `71` §3). Bonus support is **not** claimed |
| 1.9 | P7-QUALITY-GATE | معالجة الفحوص الثابتة الثمانية وأخطاء TypeScript المتبقية وتصحيح الاختبارات الناقصة، وتأسيس بوابة CI قابلة لإعادة التنفيذ دون إخفاء الأخطاء أو إضعاف التحقق. | Fix the eight static checks and the remaining TypeScript errors, correct incomplete tests, and establish a re-executable CI gate without hiding errors or weakening verification | **Approved**; implemented (`72` §2, §8). GitHub Actions execution status: `72` §8 |

The Phase 6 questions "Bonus transactions", "Payroll-exempt transaction types", "Default grant of `finance:bulk-create`" (no automatic grant: 1.7), "Historical migration chain (MIG-01)" and "Restore script ACL (RR-01)" are answered by 1.7, 1.8, 1.2 and 1.1. BD-07, BD-08, BD-14 and BD-45 leave the pending list.

Still pending (not converted into approvals): BD-02, BD-09, BD-44; historical global payroll locks (BD-41 remainder); retention, legal holds and destruction; public holidays; tenant notification rules and intervals; recurring reminders; external calendar; CSV bulk financial import; bonuses and payroll-exempt types (deferred by 1.8 to separate development); appointment catalogue and agency-side appointment access; procurement rules and notifications; workflow reopening and backward transitions; ledger retention; the R-1 ledger catch-up.

New questions raised by Phase 7A (not decided; `77` §10, `71` §2):

| Topic | Question | Found in | Recommendation |
|---|---|---|---|
| #42 tenant membership administration | `tenant-members` accepts the tenant **System Admin role name** (in its own tenant) as authority to grant memberships and set roles, without a permission check. BD-07 forbids name bypasses of sensitive permissions, but changing this needs its own decision (1.4: "توثيق أي استثناء قائم يحتاج قرارًا منفصلًا") | `71` §2.4 | Decide which permission governs membership administration, then enforce it |
| Default-role grant gaps | With role AND permission enforced, 252 (route × role) pairs list a role that does not hold the route's permission by default (HR Manager 99, Recruiter 61, Finance 55, Compliance Officer 24, others 13); those routes now refuse the role (fail closed). They include the self-service profile, preferences and photo routes for five roles | `71` §2.1; `evidence/phase7a/authz/default-role-grant-gaps.md` | Decide the intended grants per role (or approve self-service route exceptions) **before release**; production synchronization only with approval |
| Bulk user import membership | `users` bulk import does not create the tenant membership that single create does, so imported users are refused with `TENANT.ASSOCIATION_REQUIRED` (fails closed) | `71` §2.2 | Decide whether bulk import should create memberships under the same rules as single create |
| Residual dependency majors | Remaining advisories need incompatible major upgrades (none reachable as high / critical at runtime, `71` §1) | `71` §1 | Approve the major upgrades separately |

### Phase 7A completion and authorization compatibility review (2026-12-06; `78`, `79`)

The review of 2026-12-06 asked for proposals, not changes. **Nothing below is approved.** Each item stays pending until the product owner approves it explicitly. No grant, decorator, membership or synchronization was changed to obtain a result.

| Id | Topic | Proposal | Where | Status |
|---|---|---|---|---|
| D-01 | Membership administration authority (#42) | `tenants:manage-members` required **with** the System Admin role and the session-tenant match; SUPER keeps cross-tenant management; guardrails: no self-change, last admin protected, audit entry | `78` §5 | **Approved 2026-12-06; implemented `83`** |
| D-02 | Default-role grants under BD-07 (252 route × role pairs, 81 role-permission groups, 42 permissions) | Final matrix `78` §2. Class 1: 21 grants (68 pairs). Class 4: 5 declaration corrections (11 pairs). Class 3: 18 confirmed denials (71 pairs). Class 5: decisions R-01 – R-11 (78 pairs) | `78` §1 – §3 | **Approved 2026-12-06; implemented `81`** |
| S-1 | Own-account self-service (class 2: 24 pairs, five roles) | An `@OwnAccount()` policy: authenticated, identity-bound, BD-45 tenant rule, field allowlist, validated preferences, private photo; no `users:*` grant | `78` §4 | **Approved 2026-12-06; implemented `83`** |
| D-03 | Memberships for bulk-imported users | Same rules as single creation, one transaction per user; **no backfill** of historical accounts | `78` §6 | **Approved 2026-12-06; implemented `83`** |
| D-04 | Residual dependency majors | Separate major-upgrade approval | `71` §1 | **Pending** |
| PD-REV082-01 | May a deliberate global revocation of `tenants:manage-members` from the System Admin role (Roles UI or change set) leave companies without an active administrator? D-01 protects the last administrator; D-07 allows a reviewed revocation and forbids silently restoring it | Engineering does not choose. Current behaviour: applied, not restored, impact (companies left without an administrator) recorded in the role audit; `administration-impact.ts` reports it before a change set is approved. Options: refuse while it would leave a company without an administrator, or keep the current behaviour. Recovery of a company without any administrator is not defined | `83` §5.5 | **Approved 2026-12-07 (`87` §1, verbatim): refuse — a global role-permission change or change set that would leave a previously administered active company without its last authorized administrator is refused in its transaction; nothing is restored; recovery of companies without any administrator stays pending. Implemented and verified locally (`88`)** |
| D-07 | Permission-synchronization design (REV-078) | Separate operations P1 – P6; new permissions granted to nobody automatically; reconciliation dry-run by default; transactional, audited, local-only by default. Until approved: never run `db:sync-permissions` or `prisma db seed` against an existing installation | `79` | **Approved 2026-12-06 (REV-078); implemented `82`** |
| R-01 | Who creates partner agencies | Recommendation: tenant System Admin only | `78` §3.5 | **Approved 2026-12-06; implemented `81` §3** |
| R-02 | Separate payroll-lock permission (`attendance:lock`) | Optional; today locks share `attendance:create` / `:delete` | `78` §3.1 | **Approved 2026-12-06; implemented `81` §3 (explicit-only `attendance:lock`)** |
| R-03 | HR access to employee / applicant finance | Recommendation: read only | `78` §3.5 | **Approved 2026-12-06; implemented `81` §3** |
| R-04 | Who maintains company (employer) profiles; contract-mapping read; dedicated `company-profiles:*` permission | Decision needed | `78` §3.5 | **Approved 2026-12-06; implemented `81` §3** |
| R-05 | Who restores from the recycle bin (after the declaration correction to `recycle-bin:restore`) | Recommendation: System Admin only | `78` §3.4 | **Approved 2026-12-06; implemented `81` §3** |
| R-06 | Fleet management (HR) and vehicle data for Finance | Decision needed; Finance: no until decided | `78` §3.5 | **Approved 2026-12-06; implemented `81` §3** |
| R-07 | Recruiter attendance writes | Recommendation: no | `78` §3.5 | **Approved 2026-12-06; implemented `81` §3** |
| R-08 | Compliance Officer opens legacy work-permit / visa cases | Recommendation: yes | `78` §3.5 | **Approved 2026-12-06; implemented `81` §3** |
| R-09 | Finance access to the document module | Recommendation: no | `78` §3.5 | **Approved 2026-12-06; implemented `81` §3 (incl. report sources)** |
| R-10 | Agency User may request an applicant deletion | Recommendation: yes (request only) | `78` §3.5 | **Approved 2026-12-06; implemented `81` §3** |
| R-11 | Read Only receives every `:read` (users, roles, logs, finance, settings) | Recommendation: limit to business modules | `78` §3.5, `79` §2 | **Approved 2026-12-06; implemented `81` §3** |

These items were recorded as release blockers in `76` §4.3. **Phase 7A-RBAC (2026-12-06):** the seventeen decisions D-07/REV-078, S-1, D-01, D-03, D-02, R-01 – R-11 and REV-079 – REV-081 were approved (verbatim in `80`) and implemented (`81` – `85`); results and the engineering outcome are in `84` and `86`. D-04 (residual dependency majors) remains pending. Still pending and not decided by Phase 7A-RBAC: membership permission overrides activation (REV-080, proposal in `85`), the R-02 historical global-lock semantics, the HR contract document-type setting (one PENDING_BLOCKED pair, `81` §8), and an agency-facing deletion-request status read. **REV-082 (2026-12-07)** completed the approved D-01 protection on the `/users/:id` paths and the agency override (`83` §5); it raised one new pending decision, PD-REV082-01 (global revocation of `tenants:manage-members`), and decided nothing else.


**PD-REV082-01 and P7B-READ-ONLY (2026-12-07).** Both approved (verbatim in `87`). PD-REV082-01 is implemented and verified locally (`88`). The Phase 7B assessment was started after the engineering gate and is BLOCKED by missing read-only access (`89` §2, §4); no operational fact was established. Still pending: BD-02, BD-09, BD-44, D-04, recovery of companies without an administrator, REV-080 precedence and activation, tenant-specific role grants, production grants and revocations, historical account assignments, historical global payroll-lock semantics, the HR contract document-type mapping, the submitter's deletion-request status read, retention and destruction, procurement rules, workflow reopening, appointment catalogue changes, bonus-payment semantics, payroll-exempt finance types, production-derived data handling, staging and deployment, production migrations and backfills, SEC-16 conversion, CDN invalidation and cutover (`87` §4).

## 4. Additive-only database policy and the AO-1 release path (2026-12-16)

**Decided (binding, permanent): the strict additive-only database policy** (`101`). The existing production database is authoritative. Decided by the product owner, 2026-12-16.

| ID | Rule | Status / Decision |
|---|---|---|
| DB-01 | Existing production fields are immutable during upgrades. | **Decided** 2026-12-16 |
| DB-02 | Existing production data must be preserved exactly during upgrades. | **Decided** 2026-12-16 |
| DB-03 | New functionality must use additive structures or application-level compatibility adapters. | **Decided** 2026-12-16 |
| DB-04 | Existing constraints, relationships, indexes and ENUM definitions must be preserved. | **Decided** 2026-12-16 |
| DB-05 | No automatic data cleanup, backfill or destructive schema synchronization. | **Decided** 2026-12-16 |
| DB-06 | Every future release must pass an automated additive-only compatibility gate. | **Decided** 2026-12-16 |
| DB-07 | Production execution always requires a separate explicit operational authorization. | **Decided** 2026-12-16 |
| R1 / A-1 … A-13 | The R1 reconciliation (`99`) and the decisions A-1 … A-13 as a migration package | **Not approved** 2026-12-16. Superseded by AO-1. Kept for traceability only. |
| F-1 … F-11 | Historical orphan handling (`100`) | **Kept where compliant.** F-1 withdrawn from the release path; F-8, F-9 redesigned; F-2 … F-7, F-10, F-11 kept (`102` §8.2) |

**Decisions of the product owner on AO-D1 … AO-D18** (review of AO-1A revision 1 at `7ba6f53`, 2026-12-16; applied in `102` revision 2, §13.2; report `103`).

| ID | Subject | Decision (product owner) | Conditions | Applied in |
|---|---|---|---|---|
| AO-D1 | Production compatibility baseline | **Approved with conditions** | Read-only baseline from the restored LOCAL backup, by the operator, in a later authorized phase. Production ownership, ACLs, grants, roles and unavailable metadata remain UNVERIFIED. No production connection. | `102` §0.7, §14 (AO-1B2) |
| AO-D2 | Recording AO-1 | **Approved: option (b)** | Independent `release_migration_history`. `_prisma_migrations` rows, checksums and files preserved exactly. Never mark unexecuted migrations applied. | `102` §5.1 |
| AO-D3 | Application-level referential integrity | **Conditionally approved** | Complete write-path coverage, concurrency protection, tenant isolation, transaction safety, documented residual limits. | `102` §4.4.3, §8.3, §17 |
| AO-D4 | Vehicle notifications | **Approved: option (b)** | `vehicle_notifications`. No ENUM change. No COMPLIANCE misrepresentation. | `102` §12 |
| AO-D5 | FKs from new tables to existing tables | **Conditionally approved** | O3 preferred; O2 rejected. The 4 retained FKs included in the final comprehensive relationship assessment. No blanket FK approval. | `102` §4.3, §4.4, `102A` F (revision 2: no FK touches an existing table) |
| AO-D6 | Orphan inventory | **Approved** | Protected release evidence; exact identities; no correction, deletion, reconstruction, reassignment or backfill. | `102` §8.2 |
| AO-D7 | `candidate_delete_requests.reviewedById` on user delete | **Approved** | Preserve review history; refuse unsafe permanent deletion with 409 and a localized message. | `102` §12 |
| AO-D8 | Termination document link | **Approved** | `employment_contract_termination_links`; nothing added to or modified in `employment_contracts`; types preserved. | `102` §4.6 |
| AO-D9 | Legacy global attendance locks | **Approved** | Preserve BD-41-B: legacy global locks apply to historical orphans only; platform-only management; unknown ownership fails closed. | `102` §9.3 |
| AO-D10 | Rollback with extension locks | **Requires redesign** | Replace with the protected compatibility rollback architecture. | `102` §9.6, §9.7, §16 |
| AO-D11 | Index builds | **Approved with conditions** | `CONCURRENTLY` for reviewed large tables; approved additive indexes only; failure recovery, ownership verification, retry controls, INVALID detection; never modify or remove a pre-existing index. | `102` §11.9 |
| AO-D12 | Production-only objects in Prisma | **Approved** | Model accurately (native types, precision, defaults, nullability, physical names); document what Prisma cannot represent. | `102` §7.3 |
| AO-D13 | Payroll write-fence triggers | **Explicitly rejected** | No trigger exception. No new triggers, rules, policies or other interception mechanisms on existing tables (specifically `attendance_records`, `documents`, `financial_records`, `financial_record_deductions`, `financial_record_attachments`). F1 kept only as a rejected historical alternative; no replacement that silently changes existing database behaviour. | `101` §3.1, `102` §9.9 |
| AO-D14 | Private profile notes | **Approved with conditions** | Physically separate private-note tables and isolated private attachment storage; privacy at creation; historical notes unchanged; publishing is an explicit authorized operation creating a separate public record; no implicit publication. | `102` §4.5 |
| AO-D15 | E-mail deferral | **Approved: option (b)** | `notification_email_deferrals`; prevent early delivery during compatibility rollback; preserve outbox definitions and behaviour. | `102` §4.7 |
| AO-D16 | Snapshots in O3 rows | **Conditionally approved** | Minimum snapshot; field-by-field justification; avoid PII duplication; define authorization, retention and privacy. | `102` §4.4.4 |
| AO-D17 | Legacy start-up phantom-photo DELETE | **Rejected as proposed** | Do not restrict document names. The compatibility rollback build must eliminate the legacy photo deletion and destructive start-up operations. | `102` §11.8, §16.3 |
| AO-D18 | Deployment mode | **Approved** | No overlap of incompatible versions during deployment or rollback; technical enforcement and verification mandatory. | `102` §16.4, §16.5 |

**Open: new decisions requested by AO-1A revision 2** (`102` §13.3). None blocks the review of revision 2; each blocks the phase named.

| ID | Question | Recommendation (proposal only) | Blocks | Status |
|---|---|---|---|---|
| AO-D19 | Does AO-D13 cover the internal triggers a foreign key installs on an existing table? | yes: no FK touches an existing table (R-FK-1) | AO-1C | Open |
| AO-D20 | Extension payroll locks (SEC-35 fix) | keep disabled in the AO-1 release; activation only with the `102` §16.8 evidence and explicit acceptance of the residual risk | AO-1G | Open |
| AO-D21 | Historical stage notes at candidate → employee conversion | by reference, no copy | AO-1D1 | Open |
| AO-D22 | Security scope of the compatibility rollback build | compatibility patches + the security fixes the CRB needs for its own guarantees (`102` §16.3 P-8) | AO-1D2 | Open |
| AO-D23 | Immutable, digest-pinned images | CI-built image in a registry, deployed by digest; `deploy_on_push` off; deployment rights limited | AO-1E1 | Open |
| AO-D24 | Confirmation of UNVERIFIED production facts (application role, ownership, no transaction pooler) | request under a separate DB-07 authorization before AO-1F | AO-1F | Open |

## 5. Report compatibility on synthetic data (Phase 2A, 2026-12-19; `106`)

Phase 2A (testing and documentation only) reproduced the aggregate inventory of 2026-12-13 synthetically and ran the historical engine (`1a0280f`), the default engine (flag OFF) and the tenant-safe runtime (direct call) against it. With the flag OFF the platform creator of the stored finance report gets 68 records and tenant users get 52, as expected. Three findings need a decision before `TENANT_SAFE_REPORTS_ENABLED` is enabled or the list query changes. None needs a database change. `106` §19, §20.

| ID | Question | Alternatives | Recommendation (proposal only) | Blocks | Status |
|---|---|---|---|---|---|
| PHASE2A-PD-1 | What should a platform caller see in a report on the tenant-safe runtime? | (a) the selected tenant only, by the ownership rule: the finance creator sees 52 (current implementation); the 14 conflict records then reach nobody through reports. (b) the default engine's unscoped platform view: 68 | (a) if conflict records are reconciled outside reports; otherwise (b) | Enabling the flag anywhere | **Approved 2026-12-19: A plus independent financial review** (§5.1) |
| PHASE2A-PD-2 | A pre-existing cross-tenant share row (new ones are refused) lists the report, with its definition, to the other tenant's user; run, preview and export are refused. Keep it? | (a) yes, as today; (b) the list applies the run's tenant fence (application only; share rows untouched) | (b) | A list-query change (separate authorization) | **Approved 2026-12-19: B** (§5.1) |
| PHASE2A-PD-4 | Should the default engine apply the PR-03 agency scope? Today a partner-agency HR user sees 49 employees in the default engine and 6 in the safe runtime | (a) no agency restriction in the default engine (today); (b) list parity in both engines | Decide together with PD-1 | Enabling the flag; any default-engine change | **Approved 2026-12-19: B** (§5.1) |

PD-3 (BD-10 sharing) was withdrawn: `P2A-C05` shows BD-10 preserved. Findings P2A-F4 … F6 (`106` §19) are information only: the historical grouping failure and export permission gap are already fixed in the current engine; orphan accounting follows doc 100 F-4.

### 5.1 Phase 2B: approval, implementation and verification (2026-12-19; `107`)

The product owner approved the Phase 2A decisions on 2026-12-19 ("TempWorks Phase 2B — Report access and independent platform financial review"). Approval, implementation and verification are tracked separately. The Phase 2A rows and evidence above stay as recorded.

| ID | Approved option (2026-12-19) | Implementation | Verification |
|---|---|---|---|
| PHASE2A-PD-1 | **A plus independent financial review.** The safe engine always uses the selected authorized tenant, platform callers included. A separate read-only financial review serves authorized platform administrators (OPERATOR/SUPER + `finance:read`, SUPPORT excluded: assumption, `107` §5) | **Implemented on the branch**: safe-engine fallback removed; `GET /platform/financial-review` + page; audit through `platform_audit_logs`, fail closed; unscoped platform finance preview/run/export audited (`107` §4.1, §5–§8) | **Verified on synthetic disposable fixtures only** (not in any real environment): test 79 `P2A-A11-SAFE-VS-HISTORICAL-PLATFORM` (safe engine = selected tenant 52, no fallback; missing context → 400); test 80 `P2B-A01…A03`, `B01…B05`, `C01…C03`; browser `P2BBR-01…11` (EN/AR); NC-139…145, 150…154, 156 CAUGHT (`107` §10) |
| PHASE2A-PD-2 | **B.** A historical cross-tenant share confers no visibility; all share rows retained | **Implemented on the branch**: share branch fenced to the selected tenant in the query; no tenant → no share branch; platform tenant override validated (`107` §4.3) | **Verified on synthetic disposable fixtures only**: test 79 `P2A-D02-CROSS-TENANT-SHARE-LISTING` (binding; share rows kept); test 80 `P2B-D01`, `D02` (HTTP and in-process service predicate); NC-146, 147, 155 CAUGHT (`107` §10) |
| PHASE2A-PD-4 | **B.** PR-03(a) list visibility applies to the default engine too | **Implemented on the branch**: shared `report-agency-scope.ts` predicate in the default engine before filtering, grouping, aggregation, sorting, paging and export (`107` §4.4) | **Verified on synthetic disposable fixtures only**: test 79 `P2A-F03`, `F04` (6 = 5 + 1 in both engines), `C01/C02`, `C05` (BD-10 in both engines); NC-148, 149 CAUGHT (`107` §10) |
| PHASE2A-PD-3 | **Withdrawn.** BD-10 preserved (an employee grant never implies document access) | No change | `P2A-C05` in both engines; NC-149 |

| ID | Question | Alternatives | Recommendation (proposal only) | Blocks | Status |
|---|---|---|---|---|---|
| PHASE2B-CUTOVER | When should the default engine's legacy unscoped platform view of finance reports (68 for the platform creator, audited since Phase 2B) be replaced by the selected-tenant view (safe engine, PD-1 = A)? | (a) together with enabling `TENANT_SAFE_REPORTS_ENABLED`; (b) earlier, as a default-engine change; (c) keep while the flag is OFF | (a), after the independent review has been used to resolve the 14 conflict records operationally | Enabling the flag; any change to the legacy platform path | Open (future decision, `107` §9) |

### 5.2 Phase 2C engineering checkpoint · 2026-12-19

| Decision | Owner direction | Implementation and synthetic evidence | Operational authority |
|---|---|---|---|
| Phase 2B | Accept fb5ec76 as engineering baseline | Prior evidence retained. See 108 for a time-zone-sensitive baseline check. | No release acceptance |
| PHASE2B-CUTOVER | A in principle. Ordinary platform finance follows the selected tenant at a future authorized switch. | OFF still has the audited global view. Direct calls check the narrower view. | Switch, timing, reconciliation and rollout withheld |
| Grouping | Valid groups and single summaries in the inactive implementation | Implemented for supported fields. Monetary operations require currency scope. See 108. | No activation |
| Review | OPERATOR or SUPER with effective finance:read, excluding SUPPORT | Guard policy unchanged. Review validation failures audited, private caching prohibited. | No grants or data changes |
| Performance and audit | Fictional benchmarking and route-local denial handling | Benchmarked to 100,000. Review latency needs investigation. Guard-level logging remains open. | No real workload, DDL or active query redesign |

The direct document_types catalog, currency-less costs, review performance and audit coverage before the service require separate decisions. No Phase 2D authorization.

### 5.3 Phase 2C · Financial review follow-up, 19 December 2026

The owner subsequently authorized improving the financial review and completing synthetic checks. [109](109-PHASE-2C-FINANCIAL-REVIEW-VERIFICATION.md) records the application-only optimization to one shared financial query, paired comparison and further validation. This supersedes the query-design restriction in §5.2 for this implementation only. The access policy, default routing, disabled switch, historical data and independent audit boundary are unchanged. Live performance targets, real-data review, guard-level logging and all operational approvals remain open. **HOLD**.

### 5.4 Phase 2C engineering acceptance and dependency maintenance · 19 December 2026

The owner accepted the engineering checkpoint at `fb13d62` ([109](109-PHASE-2C-FINANCIAL-REVIEW-VERIFICATION.md)) and requested attention to the outstanding security findings. [110](110-DEPENDENCY-MAINTENANCE.md) records the compatible BD-14 changes. Incompatible major upgrades and acceptance of residual risk remain separate decisions. All operational approvals remain open, including the report switch, database work, merge and deployment. **HOLD**.

### 5.5 BD-14 major dependency upgrade · 20 December 2026

The owner authorized addressing the remaining moderate advisories, including a coordinated NestJS major upgrade. [111](111-NEST11-DEPENDENCY-VERIFICATION.md) records the engineering work on the existing draft branch. This closes no operational or historical-data decision. The three BD-09 observations, main, merge, deployment, existing databases and the report-engine switch remain outside this approval.
