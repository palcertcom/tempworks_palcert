# 107 — Phase 2B: report access decisions and the independent platform financial review

| | |
|---|---|
| Status | **Delivered for product-owner review (Phase 2B review point). Application-only.** No schema, migration, database object, stored permission, role, configuration or feature-flag change. `TENANT_SAFE_REPORTS_ENABLED` stays OFF. Not merged, not deployed. No later phase started. |
| Authorized | "TempWorks Phase 2B — Report access and independent platform financial review", product-owner approval 2026-12-19 |
| Decisions | PHASE2A-PD-1 = **A plus independent financial review**; PD-2 = **B**; PD-4 = **B**; PD-3 **withdrawn** (BD-10 preserved). Register: `08` §5 |
| Baseline | `559ee73ad5986c66b8945231765e9dc0885aea09` (Phase 2A final) |
| Database policy | Additive-only DB-01 … DB-07. Nothing in this phase needs or makes a database change. Tests ran only in disposable, loopback-only PostgreSQL instances created for one run and destroyed with it (§3). |
| Evidence | `evidence/phase-2b/` (§15). Synthetic, fictional data only. |

## 1. Executive summary

Phase 2B implements the three approved report-access decisions and adds a separate, read-only financial review for authorized platform administrators.

| Path | Expected (§4 of the authorization) | Result |
|---|---|---|
| Default engine, flag OFF, platform creator of the private finance report | historical 68, no expansion | **68** (unchanged; now audited, §8) |
| Default engine, tenant users | Redwater 52, Oakmoor 2 | **52 / 2** (unchanged) |
| Safe engine, direct call | selected tenant only: 52 / 2; missing tenant context refused | **52 / 2**, platform callers included; **no context → 400 `REPORT.TENANT_CONTEXT_REQUIRED`**, never a fallback |
| Independent review | all 68 active records, exactly 14 conflicts; conflicts-only returns exactly those 14 | **68** synthetic active records (plus the base fixture's tenant-consistent records), **exactly 14 CONFLICT**, conflicts-only = **those 14** |

- **PD-1 = A.** The tenant-safe engine always uses the selected, authorized tenant, also for platform callers. The soft fallback to the less restricted engine when no tenant context exists is removed.
- **Independent financial review.** `GET /platform/financial-review` and the page `/dashboard/platform/financial-review` (§5–§7). OPERATOR or SUPER plus effective `finance:read`. Every non-deleted financial record. The stored tenant and the derived owner tenant are shown side by side. Classes: MATCHING / INFERRED / CONFLICT / UNRESOLVED. Exact per-currency totals over the whole filtered set, with conflicts separated. One snapshot. Read-only. Audited before release; it fails closed if the audit entry cannot be written.
- **PD-2 = B.** A share confers visibility only when the report belongs to the selected tenant. This is enforced in the database query. A session without a tenant never validates a share. The selected-tenant override of a platform caller is validated against server data. Every share row is retained.
- **PD-4 = B.** The default engine applies the same PR-03(a) agency policy (`report-agency-scope.ts`) as the safe engine, before filtering, grouping, aggregation, sorting, paging and export. The partner-agency HR user now sees **6** employees in both engines (5 own + 1 `canView` grant). The **49** is historical.
- **Disclosure.** The legacy unscoped platform path of the default engine stays as it was while the flag is OFF (68 for the platform creator). It is now audited and fails closed. Replacing it is a **future cutover decision** (§9).

**Results** (synthetic disposable fixtures only; §10):
- Test 80 (14) and test 79 (34): all PASS. The three former OBSERVED decision probes are now binding tests.
- Negative controls NC-121 … NC-156: **36/36 CAUGHT**.
- Browser suite `--phases=2b`: **12/12** in English and Arabic.
- Full release gate on PostgreSQL **18.3**: all 16 steps exit 0. On PostgreSQL **16**: all 16 steps exit 0 (16.15; same counts as 18.3: Profile A 945 PASS + 3 pre-existing OBSERVED, Profile B 98, browser 122, legacy 22, migrations, backup/restore 11/11, private storage 5/5, dependency audit OK). The first PG16 attempt failed at step 11 because of how version 18 was hidden, not because of a defect, and the whole gate was re-run (§10.2).
- Preservation: no schema or data change, every pre-existing audit row byte-identical, Phase 2A evidence untouched (§11).

## 2. Baseline and approval

- Start: `559ee73` (branch `claude/tempworks-software2-improvements`, clean, equal to `origin`). Flag default `false` verified.
- Approval: 2026-12-19, "Phase 2B — Report access and independent platform financial review". Scope: backend, financial review UI, tests, evidence and documentation; validate, report, stop. No merge, no deployment, no activation, no later phase.
- Preserved decisions: BD-01, BD-03, BD-05, BD-10, BD-46, BD-47, SEC-08, REV-045, private-report access and source permissions. No unrelated decision was taken.

## 3. Boundaries kept (authorization §3)

| # | Boundary | How it was kept |
|---|---|---|
| 1 | No production, restored, customer, staging or pre-existing database; no credentials | Only the suite's own instance: `initdb` under the git-ignored work directory, 127.0.0.1 only, identity token checked before setup and teardown, removed after each run. PostgreSQL 16.15 and 18.3 binaries of this machine (§10). |
| 2 | No schema / migration / object / role / permission-row / config change; no repair, backfill, re-stamp or deletion | `git diff 559ee73 -- backend/prisma` is empty; no migration file; no configuration or flag file changed (§11). Tests that remove an authority row restore the identical row, which the fingerprints prove. |
| 3 | Disposable fixtures only; destroy only what this run created | Fixtures are built and removed by the tests themselves (`buildPhase2aFixture` / `removePhase2aFixture`) inside the disposable instance. |
| 4 | Read-only business access; existing audit mechanism; fail closed | The review only reads. Audit uses the existing `platform_audit_logs` (§8). No new table or store. Audit failure → 503 with no data. |
| 5 | Flag OFF; no fallback | `TENANT_SAFE_REPORTS_ENABLED` untouched (default false). The safe engine is exercised by direct invocation in the harness. The safe engine's fallback to the default engine is removed (§4.1). |
| 6 | No unrelated refactor, dependency, lockfile, permission widening, RLS; no change to money, rounding or formats | No `package.json` / lockfile change. No new role or permission. Monetary calculations and Excel/Word/PDF formats untouched (Phase 1 tests 78 still pass). |

## 4. Decisions implemented

### 4.1 PHASE2A-PD-1 = A (safe engine: selected tenant only)

- `ReportsService.executeReportTenantSafe` always requires a tenant context. Without one it throws 400 `REPORT.TENANT_CONTEXT_REQUIRED`.
- **Before:** with `TENANT_CONTEXT_REQUIRED_FOR_SAFE_REPORTS` set to false, a request without context fell back once to the default engine (`__forceLegacyOnce`), which has the unscoped platform view.
- **After:** that fallback is removed. The flag itself is unchanged in `flags.ts` and in the staging scripts; it no longer weakens the safe engine.
- Platform callers in the safe engine see their selected tenant only: 52 for Redwater, none of the 14 conflicts.

### 4.2 Independent platform financial review (§5–§8)

The second half of PD-1: the conflict records stay visible to authorized platform reviewers in a separate read-only view, independent of saved reports.

### 4.3 PHASE2A-PD-2 = B (shares within the selected tenant)

`ReportsService.accessibleReportsWhere` (used by the list and by every run, preview and export lookup):

| Branch | Before | After |
|---|---|---|
| own reports | `createdById = caller` | unchanged |
| shared | `shares.some(userId = caller)`; the tenant was not checked in the list (run/export refused later with 404) | `tenantId = selected tenant AND shares.some(userId = caller)`, **in the query**; no selected tenant → the branch is not added |
| public in tenant | `visibility = PUBLIC_IN_TENANT AND tenantId = selected` (with `reports:read`) | unchanged |

- `findAll`'s `tenantId` override: only a platform caller may name one, and a tenant that does not exist is refused with `TENANT.SELECTION_NOT_AUTHORIZED`. A tenant caller's override is ignored.
- Kept: the non-disclosing 404 for a foreign report, the rejection of new cross-tenant shares, and every existing share row (test `P2A-D02 SHARE_ROWS_KEPT` compares `report_shares` before and after).

### 4.4 PHASE2A-PD-4 = B (agency scope in the default engine)

- One policy, no copies. `report-agency-scope.ts` (`reportAgencyScope`, PR-03(a)) now also provides `agencyScopeSql`, which both engines use.
- In the default engine the predicate joins the primary-table conditions inside `executeReport`, before filters, grouping, aggregation, sorting, paging, the count and the export, all of which read the same `WHERE`.
- Rules (unchanged PR-03(a)):
  - employees: own agency, plus employees granted to the agency with `canView = true`;
  - applicants: own agency;
  - agencies: tenant-wide for tenant-level roles, own agency for agency-bound roles;
  - vehicles and other sources: no agency restriction;
  - platform callers: none.
- A source whose primary table is agency-scoped but has no agency definition is refused (`REPORT.SOURCE_NOT_TENANT_SCOPED`) rather than run unscoped.
- BD-10 preserved: a grant widens the employee row only, never the documents. `P2A-C05` now checks both engines: joined documents of the granted employee are a subset of what the documents list shows the same user.

| Persona / report | Before (default engine) | After (default engine) | Safe engine |
|---|---|---|---|
| Partner-agency HR, employees | 49 (whole tenant) | **6** (5 own + 1 grant) | 6 |
| Redwater System Admin (agency R), employees_documents | 49 parents | 44 parents (own agency + grants) | 44 |
| Platform creator | unrestricted | unrestricted (platform) | n/a (selected tenant) |

### 4.5 PD-3 withdrawn, BD-10 preserved

There is no change for PD-3. BD-10 is asserted in both engines (§4.4) and by NC-149.

## 5. Independent review — API and access

`GET /platform/financial-review?page&pageSize&classification&tenantId` (`backend/src/finance/platform-financial-review.controller.ts`).

| Guard | Effect |
|---|---|
| `JwtAuthGuard` | live session; anonymous → 401 |
| `@PlatformOnly('OPERATOR')` (`tenant-authority.ts`, RolesGuard) | live `platform_admins` row of level OPERATOR or SUPER. SUPPORT refused (`AUTH.PLATFORM_ADMIN_REQUIRED`). Never a role name, agency or client flag (BD-01) |
| `@RequirePermission('finance:read')` (AND, REV-081) | effective permission of the caller's role in the selected tenant, live per request |

- **Assumption (documented as required):** the default policy is OPERATOR or SUPER plus effective `finance:read`, excluding SUPPORT. No new role, permission or level was created.
- Missing, revoked or ambiguous authority is denied on the next request with the same token (test `P2B-A02`; browser `P2BBR-08`).

**Parameters**
- `page` ≥ 1 and `pageSize` 1–100 (default 25): integers, otherwise 400 `VALIDATION.INVALID`.
- `classification`: `ALL` or one class.
- `tenantId`: an existing tenant (`[A-Za-z0-9-]`, ≤ 64), otherwise 403 `TENANT.SELECTION_NOT_AUTHORIZED`, without saying whether it exists. That refusal is audited as DENIED.
- There is no all-tenants switch and no report bypass: unknown parameters are ignored.

### 5.1 Access matrix (test `P2B-A01`, browser `P2BBR-01/02`)

| Persona (fictional) | Platform level | finance:read | API | Navigation | Direct URL |
|---|---|---|---|---|---|
| CREATOR (System Admin) | OPERATOR | yes | **200** | shown | page |
| SUPER (System Admin) | SUPER | yes | **200** | shown | page |
| SUPPORT (System Admin) | SUPPORT | yes | 403 `AUTH.PLATFORM_ADMIN_REQUIRED` | hidden | denied |
| PA_REC (Recruiter) | OPERATOR | **no** | 403 | hidden | denied |
| SYSADMIN / TADMIN (tenant System Admin) | none | yes | 403 | hidden | denied |
| FIN (Finance) | none | yes | 403 | hidden | denied |
| HR, SHARED (HR Manager) | none | — | 403 | hidden | — |
| AGHR (partner-agency HR) | none | — | 403 | hidden | — |
| REC (Recruiter), RO (Read Only) | none | — | 403 | — | — |
| O_HR (other tenant) | none | — | 403 | — | — |
| MULTI (home tenant), MULTI_O (switched) | none | — | 403 | — | — |
| NOTENANT (no membership) | none | — | 403 | — | — |
| anonymous | — | — | 401 | — | — |
| CREATOR after `platform_admins` row removed | — | — | 403 | — | denied |
| CREATOR after `finance:read` removed from its role | OPERATOR | no | 403 | — | denied (page drops rows) |

## 6. Population, classification and totals

**Population:** every financial record with `deletedAt IS NULL`. A record whose parent is soft-deleted or missing is kept. `parentState` is `ACTIVE` or `SOFT_DELETED`; it is `null` when the parent row does not exist, and such a record is UNRESOLVED (test `P2B-B05`).

**Ownership:** the derivation the report engines use (`report-tenant-scope.ts`, `financialRecordOwnershipSql`).
- **Stored tenant:** the `tenantId` column.
- **Derived owner tenant:** the tenant of the employee, applicant, agency or attendance record the row belongs to. For a person this is the stamp, or the agency's tenant; if those two disagree, the owner is inconsistent.
- Nothing is written back.

| Class | Rule | Attributed to a tenant? |
|---|---|---|
| MATCHING | stored and derived known and equal | yes (that tenant) |
| INFERRED | stored empty, derived known | yes (derived) |
| CONFLICT | stored and derived known and different, or owner inconsistent | **no** |
| UNRESOLVED | derived cannot be determined (never guessed) | **no** |

**Tenant filter T:** rows whose stored tenant **or** derived tenant is T. A conflict between two tenants therefore appears under both filters, always as CONFLICT and never in either tenant's figures. The page states this rule.

**Totals:**
- PostgreSQL `numeric` sums, returned as strings (exact decimals), per currency, over the **whole** filtered set, never the page.
- Three separate groups: attributed, conflict and unresolved. Currencies are never added together.
- Counts, totals, the per-tenant attribution and the page come from one `REPEATABLE READ, READ ONLY` snapshot (`inReportSnapshot`).

**Order:** `transactionDate DESC, id ASC` (a total order). Offset paging.

**Fields:** id, reference (`payrollReference`), entity type, transaction date, type, status, currency, the three amounts, stored and derived tenant (id and name), owner-inconsistent flag, class, attributed tenant, parent state. No person names, descriptions, notes, attachments, storage locators or payer details.

### 6.1 Classification examples (fictional fixture)

Taken from the review response of test `P2B-B01` (fictional references, tenants R = Redwater Staffing (fictional), O = Oakmoor Labour (fictional)):

| Reference | Stored tenant | Derived owner tenant | Class | Attributed to |
|---|---|---|---|---|
| `P2A-PR-052` | R | R (employee of an R agency) | MATCHING | R |
| `P2A-PR-068` | — (empty) | O (employee of an O agency) | INFERRED | O |
| `P2A-PR-066` | R | O (employee of an O agency) | CONFLICT | none |
| record of the soft-deleted employee | R | R | MATCHING, `parentState = SOFT_DELETED` | R |
| the deleted record (`deletedAt` set) | — | — | not listed | — |

UNRESOLVED (owner not determinable) does not occur in the Phase 2A fixture: every synthetic record has a resolvable parent. Test `P2B-B05` therefore adds one temporary fictional record, `P2B-UNRESOLVED-01` (stored R, EMPLOYEE parent that does not exist), and removes it afterwards. It is:
- UNRESOLVED, with stored tenant R, derived tenant none, attributed to none, `parentState = null`;
- listed under the tenant filter R (stored tenant) and under the UNRESOLVED class filter;
- totalled only in the unresolved group, so tenant R's attributed totals stay those of its 52 records.

Test 80 also classifies every non-fixture record of the suite database with an independent model; all 36 are MATCHING (§10).

### 6.2 Fixture results (test `P2B-B01` … `B04`)

All figures come from one review response each, checked against the fixture model with exact decimal comparison.

| View | Total | MATCHING | INFERRED | CONFLICT | UNRESOLVED |
|---|---|---|---|---|---|
| Platform (all tenants), full suite database | 104 = 68 synthetic + 36 non-fixture | 52 + 36 | 2 | **14** | 0 |
| Platform, browser fixture (screenshots) | 70 = 68 + 2 | 54 | 2 | **14** | 0 |
| Conflicts only, platform | **14** | — | — | 14 | — |
| Conflicts only, tenant R | **14** (the same ids) | — | — | 14 | — |
| Tenant filter R | 66 | 52 | 0 | 14 | 0 |
| Tenant filter O | 16 | 0 | 2 | 14 | 0 |

The 68 synthetic active records are each listed exactly once. The 14 conflicts are the 14 stored-R / owner-O records of the inventory.

**Exact totals** (company disbursed / employee or agency paid / deducted), whole filtered set:

| View | Group | EUR | ILS | USD |
|---|---|---|---|---|
| Tenant R | attributed | 18 · 49382757.69 / −251.54 / 0.00 | 17 · 998.75 / 500005003.55 / −61.06 | 17 · 400006254.06 / 61728436.59 / 449382716.56 |
| Tenant R | conflict (not attributed) | 4 · 12345689.42 / 249.69 / 0.00 | 5 · 249.89 / 100001251.19 / −12.18 | 5 · 100001250.99 / 12345699.92 / 212345679.08 |
| Tenant O | attributed | 1 · 12345678.91 / 1500.00 / 0.00 | — | 1 · 99999999.99 / 0.00 / 12345678.91 |
| Tenant O | conflict (not attributed) | the same 14 as tenant R | | |

- The conflict amounts never enter either tenant's attributed totals or the per-tenant attribution (`byTenant`).
- Totals were checked with a page size of 5, so they cannot be page totals.
- Paging: the 66 rows of tenant R walked in pages of 5 are complete, disjoint and identical to one large page. Repeated reads of a page are identical. A page beyond the last is empty and keeps the total.

## 7. Review page (UI)

`src/app/pages/platform/PlatformFinancialReview.tsx`, route `platform/financial-review`, navigation entry "Financial Review (platform)".

- **Shown when:** platform level OPERATOR/SUPER **and** `finance:read`. The Sidebar's platform filter now also honours a declared permission; the existing Tenants entry has none, so it is unchanged.
- **Labels and scope:** a "Platform-wide · read-only" badge and a scope line (all tenants, or the tenant; all classes, or one).
- **Counts:** count badges per class, and the rule that conflicts are listed once and excluded from tenant figures.
- **Filters:** ownership status (all / one class) and tenant, with its semantics explained, plus "Back to all active records".
- **Tables:** totals per currency and group (whole filtered set); 25 rows per page with server paging.
- **States:** loading, empty, denied (localized), and error (localized `ErrorBanner`, e.g. `FINANCE.PLATFORM_AUDIT_UNAVAILABLE`).
- **Amounts:** exact strings with currency, rendered LTR inside RTL text.
- **Caches:** a change of user, selected tenant, platform level or permission discards every held response, and in-flight responses are ignored (sequence guard). Requests use `cache: 'no-store'`. Nothing is written to browser storage.
- **Read-only:** no edit, export, delete or other mutation.
- **Locales:** en, ar (RTL), de, sk, ru, tr; pseudo-locale generated.

Screenshots (fictional data): `screenshots/phase-2b/` (§15).

## 8. Audit behaviour

**Mechanism:** the existing `platform_audit_logs` (`PlatformAuditLog`). It is already used for platform-admin grants, tenant administration and the platform path of the tenant-safe runtime, and it has no read endpoint. No table, column, index or configuration was added. Rows are only inserted (append-only).

| Event | When | Outcome |
|---|---|---|
| `PLATFORM_FINANCIAL_REVIEW_READ` | every successful review request (page, filter, totals) | ALLOWED |
| `PLATFORM_FINANCIAL_REVIEW_READ` | an authorized principal names a refused tenant | DENIED (best effort; nothing is released either way) |
| `PLATFORM_FINANCE_REPORT_PREVIEW` / `_RUN` / `_EXPORT` | the default engine's unscoped platform path on `financial_records` (flag OFF) | ALLOWED |

**Entry contents**
- `actorId`, `createdAt`, `action`.
- `reason = phase2b-platform-financial-read`.
- `tenantId`: the filter tenant or null.
- `target`: `outcome`, `requestId` (the request correlation id) and minimal metadata. For the review: scope, class filter kind, page, page size, total, returned rows, class counts and number of currencies. For reports: scope, source, page, returned rows, total and filter count.
- `ip`, `userAgent` (≤ 256 characters).
- **Never** rows, amounts, references, names, tenant names, credentials, tokens, raw filter values or report definitions (test `P2B-C03 MINIMAL_METADATA`).

**Ordering and fail-closed**
- The entry is written and awaited **after** the snapshot and **before** anything is returned. For exports, it is written before the file is built or streamed.
- If the insert fails, the request ends with 503 `FINANCE.PLATFORM_AUDIT_UNAVAILABLE` and no rows, counts, totals or file. The page shows the localized error.
- In tests the failure is injected only in the disposable database: a synthetic audit row occupies the next sequence value and is removed afterwards.

**Accounting (test `P2B-C03`)**
- Every pre-existing audit entry is byte-identical (SHA-256 over all rows up to the starting id).
- Every new platform-finance entry matches exactly one audited request of the test, in order (actor, action, outcome, tenant scope).
- Refused (401/403/400) and failed (503) requests write none.

**Limitation (documented):** a request refused by the guards (not a platform OPERATOR/SUPER, or missing `finance:read`) is not written to the audit table. The guards have no audit hook, and adding one would let unauthorized callers cause writes. Those refusals are visible in the access log.

## 9. Legacy unscoped platform path (disclosure)

While `TENANT_SAFE_REPORTS_ENABLED` is OFF:
- the default engine still gives a platform caller the unscoped view of a finance report (68 for the creator of the stored report), exactly as historically;
- that path is now audited before release and fails closed (§8).

Replacing it with the selected-tenant view (the safe engine, PD-1 = A) is a **future cutover decision**, together with enabling the flag. It is not part of Phase 2B. Proposed register entry: `08` §5, "PHASE2B-CUTOVER".

## 10. Tests and results

Outcome categories are reported separately. **PASS** means the assertion held. **FAIL** means it did not. **XFAIL** is a recorded known defect. **OBSERVED** is a probe that records without asserting. **SKIPPED** means the test did not run. **BLOCKED** means the check could not meet the §3 conditions. **NOT RUN** means it was not attempted.

### 10.1 Local results (this machine, disposable instances)

| Check | Command / scope | Result |
|---|---|---|
| Test 80 (new, 14 tests) | `P2B-A01…A03`, `B01…B05`, `C01…C03`, `D01`, `D02`, `G01` | **14 PASS** |
| Test 79 (Phase 2A, 34 tests) | 3 former OBSERVED probes now binding: `P2A-A11-SAFE-VS-HISTORICAL-PLATFORM`, `P2A-D02-CROSS-TENANT-SHARE-LISTING`, `P2A-F04-DEFAULT-AGENCY-SCOPE`; `C01/C02` updated for PD-4; `C05` checks BD-10 in both engines; the legacy-68 and safe-52 tests stay separate | **34 PASS, 0 OBSERVED** |
| Regression, one run | files 28, 52, 60, 73, 74, 75, 76, 77, 78, 79, 80 | **151 PASS / 151** (node `--test` summary, before `P2B-B05` was added; `evidence/phase-2b/phase2b-tests-result.txt`) |
| Tests 79 + 80 after `B05` and the tightened `A11` | | **48 PASS / 48** |
| Negative controls NC-139 … NC-156 (new) | each control mutates a disposable copy of `dist`; the authoritative build is hashed before and after | **18/18 CAUGHT**; unmutated run GREEN (48); authoritative dist unchanged |
| Negative controls NC-121 … NC-138 (Phase 2A) and NC-146/148/149/154 re-run on the final test 79 | | **22/22 CAUGHT**; unmutated run GREEN (34); authoritative dist unchanged. Together: **NC-121 … NC-156, 36/36 CAUGHT** on the final tests |
| Browser `--phases=2b` (new suite, Chromium) | EN and AR: navigation, direct-access denial, platform view, read-only, conflicts-only, tenant filter, paging, RTL and six locales, revocation, audit failure, sign-out, tenant switch | **12 PASS / 12** |
| Manifest | `node test/security/lib/manifest.mjs --write` | 961 tests |

**Correction recorded during the phase.** An intermediate regression run reported "138 PASS" from the development runner, but test 80 had failed in its `before` hook (node: 151 tests, 13 failing). Test 80 had assumed that every financial record outside the fixture was a tenant-consistent employee record, which is false once other test files have run in the same database. Test 80 now classifies those records with an independent model (commit `5ae7da1`). All later figures are node's own summaries.

**Browser limit.** In `P2BBR-11` (tenant switch), the fixture role in the second tenant also holds `finance:read`. The switch therefore showed fresh data was fetched, but not the "entry disappears" branch. Losing `finance:read` in the browser is covered by `P2BBR-08` (revocation) and over HTTP by `P2B-A01` (`MULTI_O`) and `A02`.

**New negative controls (NC-139 … NC-156)**

| NC | Mutation | Caught by |
|---|---|---|
| 139 | `@PlatformOnly('OPERATOR')` removed from the review | `P2B-A01` |
| 140 | `@RequirePermission('finance:read')` removed | `P2B-A01`, `A02` |
| 141 | audit failure swallowed | `P2B-C01`, `C02` |
| 142 | unscoped platform finance report not audited | `P2B-C02`, `C03` |
| 143 | stored ≠ derived classified MATCHING | `P2B-B01`, `B02` |
| 144 | conflict rows summed into the attributed bucket | `P2B-B02`, `B03` |
| 145 | conflicts attributed to a tenant | `P2B-B02`, `B03` |
| 146 | share branch without the tenant fence | `P2A-D02-CROSS-TENANT-SHARE-LISTING` |
| 147 | a missing tenant validates a share | `P2B-D02` |
| 148 | agency term dropped from the default engine | `P2A-F04` |
| 149 | `canView` condition dropped (invalid grants) | `P2A-F04`, `P2A-C05` |
| 150 | attachment locators added to review rows | `P2B-B01` |
| 151 | totals over the page instead of the filtered set | `P2B-B03` |
| 152 | an UPDATE inside the review | `P2B-G01` |
| 153 | tenant filter on the stored tenant only | `P2B-B03` |
| 154 | safe engine falls back to the default engine | `P2A-A11-SAFE-VS-HISTORICAL-PLATFORM` |
| 155 | tenant override not validated | `P2B-D01` |
| 156 | an undeterminable owner classified MATCHING | `P2B-B05` |

**Static and build checks** (local, then again in both gates, §10.2): backend `tsc` exit 0, backend build exit 0, frontend `tsc` exit 0, frontend build exit 0; static checks 28/28 PASS; API-error localization 183/183; `saas:validate` all 6 suites pass; mutation-body guard OK. The new error codes (`REPORT.TENANT_CONTEXT_REQUIRED`, `FINANCE.PLATFORM_AUDIT_UNAVAILABLE`, `TENANT.SELECTION_NOT_AUTHORIZED`, `VALIDATION.INVALID`) are present in all six locales.

### 10.2 Full release gate (`backend/scripts/ci/release-gate.sh all`)

Both gates ran `bash backend/scripts/ci/release-gate.sh all` on commit `3bfe50b` (the final code; later commits change only documentation and evidence). Each ran on fresh disposable loopback PostgreSQL instances with synthetic data and `GATE_EVIDENCE` outside the repository (not committed). Node v22.23.5, Chromium via the pre-installed Playwright. Summaries: `evidence/phase-2b/gate-pg18-summary.txt`, `gate-pg16-summary.txt`.

| Step | PG 18.3: exit / s | PG 16.15: exit / s | Result (both gates) |
|---|---|---|---|
| 01 install | 0 / 26 | 0 / 29 | |
| 02 backend `tsc` | 0 / 18 | 0 / 19 | |
| 03 backend build | 0 / 24 | 0 / 26 | |
| 04 frontend `tsc` | 0 / 23 | 0 / 24 | |
| 05 frontend build | 0 / 14 | 0 / 15 | |
| 06 static checks | 0 / 3 | 0 / 4 | 28 PASS / 0 FAIL; API-error localization 183/183 |
| 07 mutation-body | 0 / 1 | 0 / 1 | 36 controllers; 47 unvalidated, all inventoried and reviewed (unchanged) |
| 08 self-tests | 0 / 10 | 0 / 10 | 187 pass; manifest 961 declared = 961 found; Profile A executes 948 |
| 09 security suite, Profile A | 0 / 510 | 0 / 482 | 948/948 executed: **945 PASS, 0 FAIL, 0 XFAIL, 0 XPASS, 0 SETUP/INFRA ERROR, 0 BLOCKED, 3 OBSERVED** (pre-existing `BD09-DOC-MISMATCH`, `BD09-DOC-NULL-TENANT`, `BD09-WF-ASSIGNMENT-MISMATCH`, not Phase 2B). P2A 34/34 PASS, P2B 14/14 PASS |
| 09b security suite, Profile B | 0 / 70 | 0 / 74 | 98/98 PASS; default grants equal the approved defaults (263, same SHA-256) |
| 10 legacy harnesses | 0 / 185 | 0 / 195 | 22/22 |
| 11 migrations | 0 / 131 | 0 / 124 | install + verify + status PASS; re-install refused |
| 12 browser | 0 / 1744 | 0 / 1711 | 122 PASS / 0 FAIL (phases 2: 14, 3: 33, 4: 19, 5: 14, 6: 17, 7a: 5, 7a-rbac: 20) |
| 13 backup/restore | 0 / 122 | 0 / 127 | 11/11 checks; the RR-01 control detects the defect |
| 14 private storage | 0 / 0 | 0 / 0 | 5/5 |
| 15 dependency audit | 0 / 6 | 0 / 3 | OK: only the pre-existing, documented advisories |
| 16 evidence | 0 / 0 | 0 / 0 | |
| **Gate exit** | **0** | **0** | |

The gate's browser step runs the release phases (2, 3, 4, 5, 6, 7a, 7a-rbac); the release configuration was not changed. The new `--phases=2b` suite therefore ran separately (§10.1, 12/12).

**PostgreSQL 16 isolation.** The machine has PostgreSQL 16 and 18 installed side by side, and the harness uses the highest version directory. The PG16 gate therefore ran in a private mount namespace where `/usr/lib/postgresql` held only `16`; the host was not changed. The suite logs `PostgreSQL 16.15` and the drill's `pg_dump` reports 16.15. **First PG16 attempt (superseded):** steps 01–10 exited 0 (suite on 16.15: 945 PASS / 3 OBSERVED). Step 11 then exited 1, because that attempt had hidden version 18 behind an empty directory, which the harness still selected (`initdb` not found). This was a harness-isolation problem, not an application or test defect. The whole gate was re-run from step 01 with the corrected isolation: exit 0 (table above).

**Stopped runs (recorded honestly).** One earlier PG18 gate was stopped to fix test 80 (§10.1 correction), and a second at step 2 to tighten the `A11` assertion. One negative-control run was stopped because a test file changed mid-run; its leftover suite instance was destroyed through the identity-checked teardown. Every result reported here comes from a complete run on the final tests.

### 10.3 CI

GitHub Actions workflow `release-gate` (ubuntu-24.04; runs the same `release-gate.sh` steps one by one, on the PostgreSQL server binaries the runner provides; the workflow file is unchanged).

| Commit | Run | Event | Result |
|---|---|---|---|
| `3bfe50b` (final code, the commit under both local gates) | 50479372956 | push | **success**: job `gate`, all steps 1–16 success (11:02 → 11:41 UTC) |
| `3bfe50b` | 50479378043 | pull_request | **success**: job `gate` (11:02 → 11:40 UTC) |
| `b162624` (superseded) | 50478040883 / 50478046110 | push / pull_request | cancelled by the workflow's concurrency group when `3bfe50b` was pushed; not a failure |

The documentation and evidence commit that adds this section starts a new run. Its result is reported in the PR #1 body and the phase report, not in this file, to avoid an endless doc-update loop. Local results (§10.1), the full local gates (§10.2) and CI are separate results; none of them stands in for another. Nothing was deployed: the manual `backend-image` workflow was not started.

## 11. Preservation proof

| Item | Proof |
|---|---|
| Schema | `git diff 559ee73 -- backend/prisma` is empty; no migration added; no DDL anywhere in the change. Test `P2B-G01` and `P2A-G01` compare schema metadata (columns, types, nullability, defaults, constraints, indexes, triggers, enums, sequences) before and after: equal |
| Business data | `P2B-G01`: full-row SHA-256 fingerprints and counts of 28 business, identity and authority tables equal before and after all tests (`evidence/phase-2b/phase2b-results.json`, `preservation`) |
| Temporarily removed authority rows (A02) | restored byte-identically (part of the fingerprints) |
| Temporary test rows (D02 share, B05 orphan record) | inserted only in the disposable database, removed afterwards, verified absent; fingerprints equal |
| Share rows | `P2A-D02-CROSS-TENANT-SHARE-LISTING`: every `report_shares` row equal before and after; the historical cross-tenant share row kept |
| Audit | `P2B-C03`: the 13 pre-existing `platform_audit_logs` rows are byte-identical (SHA-256); 38 new rows, each matching one audited request: `PLATFORM_FINANCIAL_REVIEW_READ` 32 ALLOWED + 3 DENIED, `PLATFORM_FINANCE_REPORT_PREVIEW/RUN/EXPORT` 1 each; none for a refused or failed request |
| Amounts and formats | Phase 1 tests 78 (10) pass unchanged; `P2A-B01` exact decimals in all engines |
| Phase 2A evidence | `git diff 559ee73 -- docs/software2-improvements/evidence/phase-2a` and doc 106 empty |
| Configuration | no change to `flags.ts`, environment files, deployment or CI files, `package.json` or lockfiles (`evidence/phase-2b/diff-check.txt`) |

## 12. Assumptions

1. Default access policy: OPERATOR or SUPER plus effective `finance:read`, SUPPORT excluded (§5), as the authorization prescribed.
2. Population = non-deleted records (`deletedAt IS NULL`), as in the finance module and both report engines. Deleted records are not reviewed.
3. Attribution follows the report engines' ownership rule (REV-045). An inconsistent owner (person stamp ≠ agency tenant) counts as CONFLICT.
4. The tenant filter accepts any existing tenant. The caller is a platform administrator whose authority already spans tenants (BD-05).
5. Guard-level refusals are not audited (§8, limitation).

## 13. Risks

| Risk | Mitigation / status |
|---|---|
| The legacy unscoped platform path remains while the flag is OFF | Audited and fail-closed. Cutover is a future decision (§9) |
| Audit table growth (one row per review request) | Minimal rows; one per request. Retention follows the existing platform audit policy (no change) |
| A failing audit store blocks platform finance reads | By design (fail closed); the localized message says why |
| Default-engine users with an agency see fewer rows (PD-4) | The approved behaviour, equal to the list pages; documented before/after (§4.4) |
| Very large finance tables: the CTE computes ownership for every row on each request | Bounded page size (100), a single snapshot, indexes unchanged. Measured only on synthetic data |

## 14. Application-only rollback

- Revert the Phase 2B commits (`git revert`) on a branch and redeploy that build. No database step, data change or migration exists to undo.
- The audit rows written meanwhile stay; they are append-only history.
- Effects of a rollback:
  - the review page and API disappear;
  - the default engine loses the agency scope and the audit;
  - the share list returns to the Phase 2A behaviour;
  - the safe engine's no-fallback rule is lost (it only matters with the flag ON, which stays OFF).

## 15. Evidence files (`evidence/phase-2b/`, `screenshots/phase-2b/`)

| File | Content |
|---|---|
| `evidence/phase-2b/phase2b-tests-result.txt` | regression run (151 tests) with every P2A/P2B test and title |
| `evidence/phase-2b/phase2b-results.json` | test 80 evidence: access matrix, review counts and exact totals, audit accounting (no amounts in the audit), fingerprints before and after |
| `evidence/phase-2b/phase2b-negative-controls-result.txt` | NC-139 … NC-156 and the re-run of NC-121 … NC-138 |
| `evidence/phase-2b/phase2b-browser-result.txt`, `phase2b-browser-results.json` | browser suite, 12 scenarios |
| `evidence/phase-2b/gate-pg18-summary.txt`, `gate-pg16-summary.txt` | release gate step exit codes, durations and versions |
| `evidence/phase-2b/validation-result.txt` | static checks, tsc, builds, `saas:validate`, localization |
| `evidence/phase-2b/diff-check.txt` | changed files vs `559ee73` and the protected-path checks |
| `screenshots/phase-2b/p2b-*.png` (16) | fictional data: navigation (OPERATOR, SUPPORT), denied, platform view and rows, conflicts-only, tenant filter, page 2, Arabic desktop / 390 px / conflicts-only, revoked, audit failure (EN, AR), after sign-out, after tenant switch |

## 16. Prohibited actions not taken

- No connection to, or inspection, copy, modification or restore of, any production, restored, customer, staging or pre-existing database. No credentials requested or used, no live data.
- No change to the Prisma schema, migrations, database objects, types, constraints, indexes, triggers, seeds, roles, memberships, stored permissions or connection configuration.
- No repair SQL, backfill, re-stamp, reassignment, deletion, soft deletion, cleanup or reconciliation write. No saved report, column, filter, sort or share rewritten.
- `TENANT_SAFE_REPORTS_ENABLED` not enabled anywhere. No other flag, default, authentication, session, deployment or release setting changed.
- No new dependency, no lockfile change, no new role or permission, no RLS or global Prisma enforcement.
- No change to monetary calculations, rounding, currencies or the Excel, Word and PDF formats.
- No merge, no deployment, no change to `main`. PR #1 stays a draft. No later phase started.
