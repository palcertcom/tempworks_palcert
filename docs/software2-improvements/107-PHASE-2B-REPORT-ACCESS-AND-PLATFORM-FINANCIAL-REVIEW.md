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

Results: ⟨RESULTS-SUMMARY⟩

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

**Population:** every financial record with `deletedAt IS NULL`. A record whose parent person is soft-deleted or missing is kept and marked (`parentState`).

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

⟨CLASS-EXAMPLES⟩

### 6.2 Fixture results (test `P2B-B01` … `B04`)

⟨REVIEW-RESULTS⟩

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

⟨TEST-RESULTS⟩

## 11. Preservation proof

⟨PRESERVATION⟩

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

⟨EVIDENCE⟩

## 16. Prohibited actions not taken

- No connection to, or inspection, copy, modification or restore of, any production, restored, customer, staging or pre-existing database. No credentials requested or used, no live data.
- No change to the Prisma schema, migrations, database objects, types, constraints, indexes, triggers, seeds, roles, memberships, stored permissions or connection configuration.
- No repair SQL, backfill, re-stamp, reassignment, deletion, soft deletion, cleanup or reconciliation write. No saved report, column, filter, sort or share rewritten.
- `TENANT_SAFE_REPORTS_ENABLED` not enabled anywhere. No other flag, default, authentication, session, deployment or release setting changed.
- No new dependency, no lockfile change, no new role or permission, no RLS or global Prisma enforcement.
- No change to monetary calculations, rounding, currencies or the Excel, Word and PDF formats.
- No merge, no deployment, no change to `main`. PR #1 stays a draft. No later phase started.
