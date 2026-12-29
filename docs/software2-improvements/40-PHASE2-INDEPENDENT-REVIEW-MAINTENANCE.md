# 40 — Phase 2 Package E: Bounded Independent-Review Maintenance (REV-045 – REV-049)

| Field | Value |
|---|---|
| Scope | The five narrowly scoped follow-ups from the Phase 1.3 independent review, the legacy regression harnesses, and the findings made while doing them. Not a general security-remediation project (authorization §8) |
| Commits | `63c903a` (REV-045 / 046 / 047), `fcdd204` (tests), `118dac0` (REV-048 fix + guard), `f31e870` (REV-048 tests), `96730ca` (legacy harnesses) |
| Results | `39` §1, §2, §6, §7 |
| Related | `36` (release gate), `04` (register), `33` – `35` (Phase 1.3) |

## 1. Summary

| Item | Result | Status |
|---|---|---|
| REV-045 Report tenant consistency | Conflicting stored-tenant / ownership rows are excluded from primary and joined report rows; never assigned to either tenant | CLOSED_IN_CODE, tested |
| REV-046 Notification subject resolution | Seven explicit outcomes; only platform and resolved subjects notify anyone; unresolved, conflicting and failed lookups fail closed | CLOSED_IN_CODE, tested |
| REV-047 Remaining tenant isolation | Finance, vehicles, workshops, maintenance and job ads: production-mode HTTP isolation tests; **five real defects found and fixed** | CLOSED_IN_CODE for the five modules, tested |
| REV-048 Mutation validation guard | Static TypeScript-AST guard + reviewed inventory; **three unsafe bodies found and fixed** (one public) | CLOSED_IN_CODE (guard in the suite), tested |
| REV-049 Dependency maintenance | Outside the authorization; inventory unchanged and re-verified; BD-14 pending | OPEN (release blocker) |
| Legacy harnesses | 14 attendance / audit-log / notification harnesses aligned with approved semantics; all 22 legacy harnesses pass | Done |
| New finding SEC-35 | Attendance payroll locks are not tenant-scoped (confirmed at runtime) | **OPEN, release-blocking**, not fixed (needs BD-41 and a migration, §8) |

## 2. REV-045 — Report tenant consistency

**Problem.** Report tenant expressions preferred a stored `tenantId` over authoritative ownership. A row stamped tenant A but owned by a tenant-B person (or a person stamped A whose agency is in B) was reported to tenant A.

**Change.** `backend/src/reports/report-tenant-scope.ts` defines, per table, the stored tenant and the ownership tenant and a `consistent()` / CONFLICT expression: a row is in scope for tenant *t* only when its stored tenant and its ownership tenant are both *t*, or one is *t* and the other is empty (valid legacy rows stay visible). `consistencyTerms(tables, tenantParam)` builds the terms for the primary table and every joined table; LEFT joins use `alias.id IS NULL OR term` so a missing optional child does not drop the parent. Applied in `reports.service.ts` (built-in reports) and `saas/reports/runtime/compose-sql.ts` (`engineTerms`, report engine). Conflicting rows are excluded from both tenants and never rewritten; no historical data was changed.

**Tests.** `REP-TENANT-CONFLICT-01` (document stamped A, owned by a B employee: in neither tenant), `-02` (employee stamped A with a B agency: excluded as primary and as joined row), `-03` (SQL-level runtime terms exclude the conflicting row).

## 3. REV-046 — Notification subject resolution

**Change.** `backend/src/notifications/notification-audience.ts` `resolveSubject()` returns one of: `PLATFORM` (no subject or an explicitly platform subject: system, backup), `RESOLVED` (subject exists, tenant unambiguous), `MISSING` (subject id unknown), `MISSING_OWNER` (owner missing or tenant-less), `CONFLICT` (stored tenant ≠ owner's tenant), `LOOKUP_FAILED` (database error), `UNSUPPORTED` (unknown subject kind). Child subjects (document, compliance alert, attendance record, maintenance record) are checked against their owner's tenant, recursively. `NotificationsService.resolveAudience` notifies only for `PLATFORM` (pending BD-08 semantics unchanged) and `RESOLVED`; every other outcome logs a warning and notifies nobody, without borrowing a fallback tenant. `resolveEntityTenant()` remains as a thin wrapper.

**Tests.** `notification-subject.selftest.mjs` (7, including a service-level `resolveAudience` test over a fake database: missing owner, conflicting metadata, failed lookup, unsupported kind). Legacy `notifications-isolation` case 9 and new case 11 (`§5`).

## 4. REV-047 — Remaining tenant isolation

**Defects found by the new production-mode HTTP tests (before the fix):**
1. Finance: `PATCH` of another tenant's financial record succeeded (200).
2. Finance: create for another tenant's employee succeeded.
3. Tenantless sessions (a real, non-platform System Admin with no tenant) listed finance records, vehicles, workshops, maintenance records and job ads of every tenant, because the predicate helper returned `{}`.
4. Workshops and maintenance: foreign-tenant detail answered 200 (`WORKSHOP_SELECT` lacked `tenantId`, so the tenant check never fired; `getMaintenanceRecord` was unscoped).
5. Job ads: the caller predicate was `{}` whenever the read pilot was off.

**Change.** New strict helpers in `backend/src/saas/prisma/active-tenant-where.ts`: `strictCallerTenantWhere` and `strictPersonTenantWhere` — a selected tenant gives `{tenantId}` (person rows also match through the agency's tenant when unstamped); a platform principal (`agencyIsSystem`, authority from the PlatformAdmin row, BD-01 / BD-03) without a selected tenant keeps the cross-tenant view; **any other tenantless session matches no row**; internal callers without a principal are unchanged. Finance: every route caller-scoped (list, detail, totals, per-person, history, export, update, delete, status, deductions, attachments); create resolves the person inside the caller's scope (foreign → 404). Vehicles: strict predicate, caller threaded through drivers, documents, stats, Excel / PDF exports, maintenance records and their attachments. Workshops: stored-tenant check now effective. Job ads: strict regardless of the pilot; legacy unstamped ads stay visible to the author's tenant; the public job board is unchanged.

**Tests** (`28-phase2-isolation-hardening.test.mjs`): `ISO-FINANCE-01`, `ISO-VEHICLES-01`, `ISO-WORKSHOPS-01`, `ISO-MAINTENANCE-01`, `ISO-JOB-ADS-01` (own rows listed and readable; foreign rows invisible, unreadable and immutable), the five `…-NOTENANT-01` tests, `ISO-NOTENANT-SESSION-01` (the tenantless principal is a real non-platform session, so the probes discriminate), `ISO-JOBBOARD-PUBLIC-01` (public board still works). Fixture: `U_NOTENANT_ADMIN`.

**Not changed / residue.** No BD-45 semantics were invented: tenantless users are refused, not migrated. Unstamped legacy finance / vehicle rows stay invisible to tenant users (existing `activeTenantWhere` semantics; data correction belongs to BD-09). Global (null-tenant) workshops remain shared and writable by tenant users (pre-existing; ownership of global configuration is BD-48). A platform user with a selected tenant still sees all job ads (unchanged). Maintenance attachments are stubs (now tenant-checked first).

## 5. REV-048 — Mutation validation guard

**Guard.** `backend/scripts/ci/mutation-body-guard.mjs` parses every controller with the TypeScript compiler and classifies each `@Body()` of a POST / PUT / PATCH / DELETE route: **SAFE** (a class DTO declared in `backend/src`, validated and stripped by the global `ValidationPipe`), **FIELD** (`@Body('name')` of one primitive), **UNSAFE** (`any`, `unknown`, `object`, `Record`, `Partial` / `Pick` / `Omit`, unions, intersections, inline object types, interfaces, type aliases, untyped). Every UNSAFE body must appear in `scripts/ci/mutation-body-exceptions.json` with file, controller, method, parameter, mitigation, public flag and a reason. The guard fails on a new unsafe body, on a stale entry and on a missing reason, so the inventory can only shrink deliberately. Current state: 32 controllers, 166 mutation bodies — 100 SAFE, 19 FIELD, 47 UNSAFE, all inventoried (46 with an explicit field allowlist in the service, 1 `OTHER`: `NotificationsAdminController.setRoleDefaults`, partially checked; follow-up to a class DTO).

**Where it runs.** GitHub Actions cannot run on this account (spending limit), and adding a `package.json` script would change a manifest. The guard therefore runs inside the security suite's self-tests (`mutation-body-guard.selftest.mjs`, 4 cases: real repository passes; a new unsafe body fails; a stale entry fails; a missing reason fails) and can be run directly: `node scripts/ci/mutation-body-guard.mjs [--json|--list]`.

**Unsafe bodies found by the triage and fixed (`118dac0`).**
1. **Public** `POST /applicants/public/submit` (no authentication) spread the body into the applicant create: a client could set `ownerUserId`, `createdById`, `deletedAt`, `deletedBy`, `approvalStatus`, `convertedToEmployeeId`, `candidateNumber`, `photoUrl` or the row `id`.
2. Staff `POST /applicants`: the same spread.
3. `PATCH /settings/workflow-stages/:id` passed the body to Prisma, including relation operations.

Fix: `stripApplicantServerOwned()` removes server-owned columns and relations before the spread; `updateWorkflowStage` writes an explicit list of editable fields. Tests: `MASS-PUBLIC-APPLICANT-01`, `MASS-STAFF-APPLICANT-01`, `MASS-STAGE-TEMPLATE-01`, each shown to fail against the unfixed services (`39` §2).

**Limit (as required).** The guard is a source-pattern check. It does not replace behavioural authorization tests and does not prove that an allowlisted service copies only safe fields; that is what the inventory's mitigation and the HTTP probes are for.

## 6. REV-049 — Dependency maintenance

Outside this authorization; BD-14 remains pending. No manifest or lockfile was changed. The inventory was re-verified on the final tree: root 12 findings (runtime 3), backend 60 (runtime 43) — unchanged from Phase 1.3 (`11`, `36`). The remediation proposal in `11` / `36` stands and remains a release blocker.

## 7. Legacy regression harnesses

The 14 attendance, audit-log and notification harnesses expected the pre-hardening behaviour (callers without a tenant, role-name global reads, broken fixtures). They were updated (`96730ca`) so that each keeps its positive authorized-access controls, negative cross-tenant controls, data-integrity assertions and fixture safety; **no case was removed and no assertion made trivially true**. Each changed expectation carries a `Phase 2 Package E (legacy harness)` comment at the case. Shared helpers in `scripts/saas/phase2/lib/workflow-harness.ts` build real tenant and platform principals and the fixtures.

| Harness | Before | After (final code, fresh DB) |
|---|---|---|
| phase247-attendance-equivalence | aborted (`ATTENDANCE.CALLER_REQUIRED`) | 12 / 12 |
| phase247-attendance-isolation | aborted | 12 / 12 |
| phase248-attendance-mutation-isolation | aborted | 17 / 17 |
| phase249-attendance-lock-period-isolation | aborted | 13 / 13 |
| phase252-audit-log-read-equivalence | 8 / 14 | 14 / 14 |
| phase252-audit-log-read-isolation | 5 / 10 | 10 / 10 |
| phase256-audit-log-rbac-tenant-binding | 11 / 15 | 15 / 15 |
| phase258-audit-log-export-csv | 11 / 17 | 17 / 17 |
| phase257-audit-log-http-endpoints | aborted (404 on read by id) | 19 / 19 (case 19 new) |
| phase259-audit-log-http-rate-limit | aborted (403, no selected tenant) | 17 / 17 |
| phase260-audit-log-http-rate-limit-envelope | aborted (403) | 17 / 17 |
| phase2-notifications-equivalence | 8 / 11 | 11 / 11 |
| phase2-notifications-isolation | 4 / 10 | 11 / 11 (case 11 new) |
| phase230-audit-log-harness | 3 / 8 | 8 / 8 |

They also passed twice back to back on one database. The 8 workflow / pipeline harnesses (unchanged since Phase 1.3) pass as well: 22 harnesses, 298 cases (`39` §7).

**Changed expectations** (classification → authority):

| Harness | Case(s) | Was → Now | Classification |
|---|---|---|---|
| attendance-equivalence | 8 | Write without a caller succeeded → 403 `CALLER_REQUIRED`, nothing written; positive control: tenant-A write stamped A | insecure → fail-closed (SEC-10) |
| attendance-isolation | 7, 10 | Only tenant A's attempt checked / bulk apply without caller → tenant A 404, no caller refused, 0 rows | insecure → fail-closed (SEC-10) |
| attendance-isolation | 9 | Create without caller → create as tenant A, stamped A | positive control (SEC-10) |
| attendance-mutation-isolation | 1, 3, 6, 9, 12, 13, 16 | Writes without a caller or across tenants → refused, rows unchanged, no audit row | insecure → fail-closed (SEC-10) |
| attendance-mutation-isolation | 2, 5, 8, 11, 14, 15 | No caller → the correct tenant's caller | positive control (SEC-10) |
| attendance-lock-period-isolation | 8 | Locked-month write without caller → employee lock for A's employee refuses (400), 0 rows; month moved to avoid the B4 collision; tenant-wide lock behaviour reported, not asserted | insecure → fail-closed (SEC-10; B4, BD-41 open) |
| attendance-lock-period-isolation | 7, 9, 10 | No caller → correct tenant caller | positive control |
| audit-log-read-equivalence | 1, 2 / 4 / 5–10 | Caller-less read returned everything → platform view is the baseline, caller-less read returns 0; tenant A ⊂ platform and all A; tenant A System Admin | fail-closed / tightened / positive control (SEC-30, BD-01, BD-05) |
| audit-log-read-isolation | 1–9 / 10 | Caller-less → frame tenant's admin; opt-out saw all → A sees exactly its rows, caller-less 0, only platform sees B and NULL | positive control / fail-closed (SEC-30, BD-01) |
| audit-log-rbac-tenant-binding | 10, 13, principals | Role name + global flag gave a global read → A only; stats must equal the DB count; real users with a session tenant | role-name read → fail-closed; tightened; fixture error (BD-01, BD-05, SEC-30) |
| audit-log-export-csv | 12 | System Admin exported all tenants → tenant export has no B / NULL rows; only platform export has them | role-name read → fail-closed (BD-01, SEC-30) |
| audit-log-http-endpoints | principals, 16, 19 (new) | Role name without a session tenant → real principals; role name saw B / NULL → exactly A's rows; tenantless non-platform user → 0 rows and retention preview 403 | fixture error; fail-closed; new (SEC-30, BD-05) |
| audit-log-http-rate-limit(-envelope) | principals | Users without a session tenant → real tenant admins; rate-limit behaviour unchanged | fixture error (BD-05) |
| notifications-equivalence / -isolation | setup | Fixture SQL aborted on the current schema (empty table), unordered `LIMIT 1` users → rows seeded by the harness, pinned tenants and users | fixture error |
| notifications-isolation | 1, 2, 5 | Prefix checks that could not fail → explicit id lists, counts equal to the DB | harness defect, tightened |
| notifications-isolation | 9, 11 (new) | Invalid event about a non-existent subject expected tenant A to be assumed → real tenant-A subject; the non-existent subject creates 0 notifications | obsolete / insecure → fail-closed (REV-046, SEC-06) |
| audit-log-tenancy-harness | setup, 1 | Non-existent actor (FK failure swallowed) → real user; pilot off inside A's context wrote NULL → stamped A | fixture error; stricter attribution (SEC-30) |

## 8. Findings made during Phase 2

### SEC-35 (new) — Attendance payroll locks are not tenant-scoped — OPEN, release-blocking

**Evidence.** Code (`attendance.controller.ts` lock routes; `attendance.service.ts` `listLockedPeriods`, `lockPeriod`, `unlockPeriod`): the lock routes pass no caller, and with the read pilot off (the production default) locks are stored with no tenant. **Confirmed at runtime** in the production-mode fixture with a throwaway probe (not committed):
- A tenant-A System Admin created a lock for a **tenant-B employee** (201; the lock row carries no tenant).
- Tenant B could then not record attendance for its own employee in that month (400 "Payroll period … is locked").
- Tenant B's lock list showed tenant A's lock **including the locking user's name and e-mail**.
- Tenant B could **delete** tenant A's lock (200).

**Impact.** Cross-tenant integrity (one tenant can block or unblock another tenant's payroll month) and disclosure of another tenant's user identity.

**Why not fixed here.** Package E is bounded to REV-045 – REV-049 (authorization §8). A correct fix must stamp locks with the tenant and scope list / lock / unlock by the caller. Stamping per-employee locks collides with the existing `UNIQUE(tenantId, year, month)` index (defect B4), which needs a **migration**. The semantics of legacy global locks are **BD-41** (pending). A partial, migration-free mitigation is possible and recommended first in Phase 3: refuse an `employeeId` outside the caller's tenant, and do not return `lockedBy` contact data across tenants.

### Corrected during the Phase 2 gate

- `documents:revert-verification` was missing from the seed list (fresh databases lacked it until the permission sync ran; `rbac:check` failed) → fixed (`851e731`).
- Document return contexts survived logout and tenant switch in the same browser tab → cleared on logout, login and tenant switch (`386f3b3`; BR-NAV-04).

### Observations (no change; recorded for review)

- Attendance reads without a caller (`listEmployeesWithStats`, `getEmployeeAttendance`) return all tenants when the pilot is off; only internal code can call them that way (the controller always passes the user).
- The audit rate-limit key is built from the role name plus the global flag (affects quotas only).
- Legacy `audit-log-http-endpoints` case 15 was always true before Phase 2 (unchanged; covered by cases 1–3).
- The candidate conversion modal has no `dialog` role (accessibility).
- Converting a candidate without nationality answers 500 (employee column NOT NULL) — pre-existing, needs a product rule.
- The document digest cron keeps its own expiry predicate (TW-007 follow-up).
