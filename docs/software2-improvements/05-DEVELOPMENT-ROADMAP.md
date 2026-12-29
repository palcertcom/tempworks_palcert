# 05 — Development Roadmap

Baseline: `63527e88f8b4b93c02cddeb78912b69be2028526`. Branch: `claude/tempworks-software2-improvements`.

Every phase starts only after **explicit product-owner authorization**, following the reviewer's examination of the previous phase (`00` §5). The scope of each phase below is a proposal. Items marked "after BD-xx" cannot be finalised until the decision in `08` is made.

## Phase overview

| Phase | Theme | Requirements | Security items | Gate to start |
|---|---|---|---|---|
| 0 | Repository audit and requirements validation | all (analysis only) | register created | ✅ complete (this document set); awaiting review |
| 1 | Security and tenant isolation | TW-024, TW-025 (+ tenant parts of TW-014 / SEC-04, TW-026 / SEC-10) | SEC-01 … SEC-25 (prioritised) | Reviewer sign-off on Phase 0; product-owner authorization; BD-01, BD-02, BD-03, BD-05, BD-06, BD-08 answered (others can follow) |
| 2 | Core bug fixes | TW-001, TW-007, TW-009 (owner bug), TW-010, TW-011, TW-012, TW-013, TW-014, TW-006 (overwrite bug), TW-023 (AD-1 dedup), TW-026 (B1 bulk validation, B4 lock key) | — | Phase 1 approved; BD-15, BD-22, BD-25…BD-29 |
| 3 | Document management | TW-002, TW-003, TW-004, TW-005, TW-006 (integration), TW-008, TW-009 (controlled revert) | SEC-16 design (private storage), SEC-24 (purge/retention) | Phase 2 approved; BD-12, BD-17…BD-21, BD-23, BD-24 |
| 4 | Workflow and notes | TW-015, TW-016, TW-017, TW-018 | — (depends on Phase 1 workflow scoping) | Phase 3 approved; BD-13, BD-30…BD-33 |
| 5 | Notification engine | TW-021, TW-022, TW-023 (mute, archived, pending deliveries) + AD-2/AD-3 outbox reliability | — | Phase 4 approved; BD-36…BD-38 |
| 6 | New features and enhancements | TW-019, TW-020, TW-026 (bulk non-attendance transactions) | — | Phase 5 approved; BD-34, BD-35, BD-39…BD-42 |
| 7 | Final system validation | all | re-test the full register | Phase 6 approved |

### Why this order

1. **Security first.** The requirements that touch documents, workflows and notifications all run on the same tenant-scoping helpers. Fixing isolation first means later phases build on correct scoping and are not re-done. TW-015, TW-016 and TW-017 also display data that is currently leaked across tenants (SEC-09).
2. **Core bugs second.** They are small, customer-visible fixes and mostly involve no migration. TW-014 depends on the SEC-04 scope fix from Phase 1.
3. **Documents → workflow → notifications.** TW-005 (required documents) feeds TW-016 (transition conditions). TW-017/TW-018 (note store) feed TW-019 (reminders). TW-021/TW-022/TW-023 change the shared scheduler and outbox, so they are done together, after AD-1 is fixed in Phase 2.
4. **New features last:** TW-019, TW-020 and TW-026 need new tables and the most business input.

## Phase 1: Security and tenant isolation (recommended plan)

**Goal:** no cross-tenant read, write or notification through any path in `04` §3.1 and §4, with **production-mode** (pilot OFF) tests that prove it.

**Principles:**
- Reuse the existing helpers (`activeTenantWhere`, `callerTenantWhere`, `isSameTenantAsCaller`, `buildSuperUserTenantWhere*`, `TenantAuditLogService`). Add no new tenancy framework and no new dependency.
- Do not change the pilot design.
- No schema change except where noted.
- Every slice is a small reviewable commit with its tests.

| Slice | Content | Findings | Tests | Migration |
|---|---|---|---|---|
| 1.0 | **Production-mode test harness.** Build the fixture through the production path (`migrate deploy` + boot heal) and add a reusable two-tenant harness that runs services with the pilot **OFF** and a production-like env classification. It must run against a local fixture only. | I-2, E-4 | Harness self-test | No |
| 1.1 | **Input validation:** `UpdateDocumentDto` whitelist; a real DTO class for `/auth/login` (tenant fields ignored); `fetchDocumentBuffer` hardening (storage-root prefix check, allowed host, no arbitrary fetch); extend `dto-tenant-whitelist-check.mjs` to fail on non-class `@Body()` types on mutation routes (with a reviewed allow-list for existing safe cases) | SEC-02, SEC-21 (mutation routes), SEC-25 | Validation-pipe probe tests; traversal/SSRF unit tests; static check | No |
| 1.2 | **Authentication session tenant:** server-side tenant resolution at login; `tenantId`/`membershipId` in the refresh token and re-validated against an ACTIVE membership; tenant carried through 2FA; frontend refreshes `current_user` after a token refresh; boot assertion that JWT secrets are set (production only); CSPRNG 2FA codes | SEC-01, SEC-12, SEC-23 | Login-injection test; refresh/switch/2FA tenant-preservation tests; revoked membership ⇒ refresh fails | No (2FA challenge may need a nullable `tenantId`: additive, only if required) |
| 1.3 | **Document access helper** `assertDocumentAccess(doc, caller, action)` used by findOne, file, bulk, update, verify, renew, archive, unarchive, remove, upload, contracts `documentId`, and the employees-module document/compliance/certification endpoints. Internal callers pass an explicit system principal. The owner tenant is authoritative; a NULL owner tenant is denied for non-platform callers. | SEC-05, SEC-07 (part), SEC-13 (code), SEC-14, SEC-18, L-3 | Two-tenant tests for every row D1–D25 | No |
| 1.4 | **Workflow/pipeline scoping** (TW-024 L1–L12) using `activeTenantWhere` plus the global-template rule from BD-06; tenant-stamp new assignments; fix the picker search that overwrites the tenant clause | SEC-09 | Two-tenant tests per path | No (data attribution of NULL-tenant assignments: dry-run report only) |
| 1.5 | **Other unscoped paths:** employee search scope (`where.AND` instead of overwriting `OR`); recycle bin list/counts/related/restore/hard-delete (+ require `deletedAt` for hard delete); compliance endpoints; `/documents/expiring`; attendance create/bulk caller gating and real-date validation; `DELETE /logs` tenant filter; `/profile-notes` RBAC and author checks | SEC-04, SEC-07, SEC-10, SEC-19, SEC-20, SEC-22, SEC-24 (guard) | Two-tenant tests; RBAC tests | No |
| 1.6 | **Notification recipient scoping:** recipients derived from the document owner's tenant (ACTIVE members), plus platform admins per BD-08; stamp `notifications.tenantId`; public upload bound to a server-issued application token | SEC-06, SEC-15 | Fan-out tests (tenant A upload ⇒ only tenant A recipients) | No |
| 1.7 | **Reports:** tenant clause in the legacy engine for document sources, or refuse non-ready sources when the tenant-safe engine is off | SEC-08 | Two-tenant report tests | No |
| 1.8 | **Platform authority** per BD-01 (e.g. stop treating the role name "System Admin" as platform authority; keep `PlatformAdmin`); `@Roles` semantics per BD-07 | SEC-11, SEC-17 | Guard tests; `tenant-filter:check` should then pass | No |
| 1.9 | **Data consistency tooling:** read-only dry-run report of `documents.tenantId` vs the owner tenant (and NULL-tenant assignments); an idempotent backfill script with dry-run as the default; tenant cascade on entity reassignment. **Run against the fixture only. Production execution is an operations task after approval (BD-09).** | SEC-13 (data) | Script tests on the fixture | Data only (no schema change) |

Exit criteria for Phase 1:
- Every `04` finding scheduled for Phase 1 is closed, or explicitly deferred by the product owner.
- The production-mode two-tenant suite passes.
- No regression against `07` (same or fewer failing checks).
- Reviewer sign-off.

## Phase 2: Core bug fixes (summary)

| Item | Requirement | Planned change (minimal, see `02` field 11) | Migration |
|---|---|---|---|
| 2.1 | TW-014 | Tokenised, whitespace-normalised, case-insensitive name search (each token must match first or last name), combined with `AND` so it never overrides scope. The same applies to applicants and candidates. | No |
| 2.2 | TW-001 | Server-side owner-name filter (resolve owner IDs per tenant, then `entityId in`); move page-only filters server-side; stop the KPI `OR` overwrite (`AND: [...]`) | No |
| 2.3 | TW-007 | One expired predicate (`archivedAt: null`, `deletedAt: null`, same tenant predicate) for the dashboard, list, KPI and widget; deep link carries the tenant | No |
| 2.4 | TW-009 | `verify` (and `update`) responses use the same owner enrichment as `findOne`; the frontend merges instead of replacing | No |
| 2.5 | TW-010 / TW-011 | Default status Active; per-page opt-in "All Tenants" default for platform users (hook option; the hook's default for the other 20 pages is unchanged); status list = Prisma enum minus INACTIVE/SUSPENDED plus TERMINATED; validated query DTO | No |
| 2.6 | TW-012 | Emergency contact optional or hidden on the initial application per BD-27; fix the Review step field | No |
| 2.7 | TW-013 | `jobTypeId` employee filter (backend + UI); conversion copies `jobTypeId`; optional backfill (dry-run) | Data only |
| 2.8 | TW-006 (bug) | Termination documents no longer overwrite the contract's `documentId` (separate link per BD-21) | Additive column if chosen |
| 2.9 | TW-023 AD-1 | Dedup probe and writer use the same key (`documentId` + tier) | No |
| 2.10 | TW-026 B1/B4 | `POST /attendance/bulk` DTO validation (`@ValidateNested`); per-employee lock unique constraint fix | Yes (index migration with down file) |

## Phases 3–6 (summary)

These phases are detailed in the per-requirement records in `02` (field 11 "Proposed minimal implementation"). They will be re-planned at the start of each phase against the decisions recorded in `08`.

| Phase | Key deliverables | New tables / columns (additive) |
|---|---|---|
| 3 | Candidate entity filter; return-to-origin navigation; preview in edit; unified required-documents resolver plus red display plus procurement status; contract/termination documents surfaced in Documents & Compliance without file duplication; archived documents on all profiles plus authorized restore plus safe deletion guard; controlled approval revert with permission, mandatory reason and audit | `document_requirement_procurements`; optional contract/termination link columns; optional retention fields |
| 4 | Notes on the workflow main page; complete-and-advance action with all mandatory conditions enforced server-side in one transaction; unified notes store; notes preserved on conversion | Optional `ProfileNote` source-stage columns |
| 5 | Weekend deferral/suppression per BD-36; configurable expiry tiers; per-document mute; archived-document exclusion verified; outbox reliability (AD-2/AD-3) and pending-delivery handling | Outbox `notBefore` (raw DDL via heal, per existing convention); document mute columns |
| 6 | Note reminders (reusing notifications); candidate appointments with configurable types; bulk non-attendance transactions per BD-39…BD-42 | `note_reminders`; `appointment_types`, `candidate_appointments`; optional `FinancialRecord.batchId` |
| 7 | Full regression (all `07` checks plus all new tests); security register re-test; updated documentation; release notes; final product-owner acceptance | — |

## Risks to the roadmap

| Risk | Mitigation |
|---|---|
| Strict scoping hides legacy NULL-tenant data (documents, assignments) | Dry-run reports and backfill before enforcement; product-owner review (BD-09) |
| Internal callers rely on "no caller ⇒ allow" | Enumerate callers first (1.3); explicit system principal |
| Forced re-login after the refresh-token change | Communicate (BD-11) |
| No CI | Local evidence recorded in `PROGRESS.md`; request Actions restoration (E-1) |
| Business decisions delay a phase | Each phase lists its blocking decisions; slices without blockers proceed |
