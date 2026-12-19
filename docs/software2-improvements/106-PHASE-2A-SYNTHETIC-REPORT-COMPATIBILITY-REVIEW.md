# 106 — Phase 2A: synthetic report compatibility and historical data preservation

| | |
|---|---|
| Status | **Delivered for product-owner review. Testing and documentation only.** No application, schema, migration, configuration or feature-flag change. `TENANT_SAFE_REPORTS_ENABLED` stays off. Phase 2B not started. |
| Authorized | Phase 2A, "Synthetic Report Compatibility and Historical Data Preservation Testing ONLY", 2026-12-18/19 |
| Baseline | `a14e35e` = Phase 1 delivery `f132e0e` plus a documentation-only commit (§2) |
| Historical reference | `1a0280f` (`backend/src/reports/reports.service.ts`, §7) |
| Database policy | Additive-only DB-01 … DB-07. Every database used here was created for one test build and discarded with it. No production, restored-production or pre-existing database was opened. |
| Evidence | `evidence/phase-2a/`: `phase2a-tests-result.txt` (34 tests with notes), `phase2a-results.json` (measured counts, differences, preservation hashes), `phase2a-negative-controls-result.txt`, `historical-engine-provenance.txt`, `validation-result.txt`. Synthetic identifiers only. |

## 1. Executive summary

A synthetic data set reproduces the aggregate inventory of 2026-12-13 (§4) exactly: ownership categories of ten tables, the document and financial conflict breakdowns, the six stored-report patterns, and 167 orphan references. Three behaviours ran against it in one disposable PostgreSQL instance:

- **A** the historical report engine of `1a0280f`, loaded unchanged from Git;
- **B** the current default engine with the flag OFF (what production would run);
- **C** the tenant-safe runtime, called directly in-process (the flag stays off).

34 tests ran: **31 PASS, 3 OBSERVED (decision probes), 0 FAIL**. 18 negative controls NC-121 … NC-138: **18 CAUGHT** (§17).

The answers to the questions of the authorization:

| # | Question | Answer |
|---|---|---|
| 1 | Does the platform creator of the stored finance report get 68 with the flag OFF? | **Yes: 68** in-process and over HTTP (run and Excel export). Same as historical. |
| 2 | Do tenant users get 52? | **Yes: 52** for every tenant-scoped caller of the report tenant with `finance:read` (Finance, HR Manager, System Admin without platform authority, a partner-agency HR user, a multi-tenant user in the report tenant). |
| 3 | What does the safe runtime return? | **52 for every caller in the report tenant, platform callers included**; 2 in the other tenant; a caller without a tenant is refused (400 `REPORT.TENANT_CONTEXT_REQUIRED`). Decision PHASE2A-PD-1. |
| 4 | Are legitimate records lost? | **Not with the flag OFF.** No row a caller may see disappears. The 14 conflict records reach only platform callers, by the approved conflict rule (REV-045). With the safe runtime they would reach nobody (PD-1). |
| 5 | Is there cross-tenant data exposure? | **No row of another tenant reached any tenant-scoped caller** in either current engine. One metadata issue: a pre-existing cross-tenant share row lists the report (name and definition, no rows) to the other tenant's user (PD-2). |
| 6 | Do the 5 employees whose documents all conflict stay visible? | **Yes.** They stay as employee rows for their owner tenant, with empty document columns, in both current engines. Their conflicting documents reach no tenant-scoped caller. |
| 7 | Do amounts or formats change? | **No.** Every amount comes back exactly as stored in all three engines and over HTTP. Excel, Word and PDF keep the approved Phase 1 format. |
| 8 | Do the six stored-report patterns stay usable? | **Yes**, for their creators and authorized readers, with definitions never rewritten. |
| 9 | Are the 152 orphan attendance records preserved? | **Yes.** Unchanged in the database; reported separately (count 152, hours 870) to the platform caller and never attributed to an employee. |
| 10 | Is a database change needed? | **No.** No finding needs one. |
| 11 | Can the issues be solved in the application alone? | **Yes**, every one (§19). |
| 12 | Which findings need a business decision? | PD-1, PD-2, PD-4 (§20). |

## 2. Exact repository baseline

| Item | Value |
|---|---|
| Branch | `claude/tempworks-software2-improvements` |
| Baseline HEAD | `a14e35e26ac6b8f3775c22b30b41442e68dd2009` (= `origin`) |
| Phase 1 delivery | `f132e0e08e3fef674bc58378794f1d011d2a3d71`; `a14e35e` changes documentation only |
| Historical reference | `1a0280fc614f187a886001e6b44f0248120d24d4` |
| Historical file | `backend/src/reports/reports.service.ts`, blob `bdd97bcf93ca55ba8175b8ba7a3fb41e5525ae49`, 1,976 lines, SHA-256 `2e05b99d5449629fa9873b45a21ad96e064c76b0e8bb311eae7e032613473aca` |
| PostgreSQL | the harness' fresh, loopback-only instance per build (`09` §3), version as installed in the test container |
| PR #1 | open, draft, unmerged |

The final commit of this phase is given in the delivery report and in `PROGRESS.md`.

## 3. Scope and restrictions

Authorized and done: reading the repository and its history; new test files, a synthetic fixture generator, test-only helpers, negative controls, this document, sanitized evidence, progress and decision-register updates.

Not done, as required: no production, restored or customer database; no credentials requested; no production records; no change to any existing database, the Prisma schema, migrations, tables, columns, types, constraints, indexes or triggers; no backfill, correction, deletion, reassignment or re-stamping; no change to stored report definitions; no change to application behaviour, authentication, authorization, the report engines or the Phase 1 export; no feature flag changed; no deployment configuration changed; nothing merged, deployed or released; PR #1 not marked ready; Phase 2B not started (§22).

Files added or changed:

| File | Kind |
|---|---|
| `backend/test/security/lib/phase2a-fixture.mjs` | synthetic fixture generator (new) |
| `backend/test/security/lib/historical-engine.mjs` | test-only loader of the `1a0280f` engine (new) |
| `backend/test/security/tests/79-phase2a-report-compatibility.test.mjs` | 34 tests (new) |
| `backend/test/security/negative-controls.mjs` | NC-121 … NC-138 appended; nothing else changed |
| `backend/test/security/manifest.mjs` | generated test manifest, regenerated with `lib/manifest.mjs --write` (adds the 34 tests of file 79) |
| `docs/software2-improvements/106-…md`, `evidence/phase-2a/`, `PROGRESS.md`, `08-OPEN-BUSINESS-DECISIONS.md` | documentation |

## 4. Reference to the supplied inventory

The aggregate inventory of 2026-12-13 (supplied by the product owner, authorization §3) is the target. No restored database was accessed; the figures are reproduced, not measured. Test `P2A-INVENTORY-01` recomputes every figure **from the synthetic database with SQL** (not from the generator's model) and compares:

| Table | Total | Unstamped | Via owner | Unresolved | Conflict |
|---|---|---|---|---|---|
| applicants | 133 | 76 | 72 | 4 | 0 |
| attendance_records | 4,919 | 4,919 | 4,767 | 152 | 0 |
| compliance_alerts | 18 | 18 | 18 | 0 | 0 |
| documents | 913 | 284 | 274 | 10 | 111 |
| employees | 70 | 5 | 4 | 1 | 0 |
| financial_records | 69 | 2 | 2 | 0 | 14 |
| maintenance_records | 1 | 1 | 1 | 0 | 0 |
| vehicles | 1 | 0 | 0 | 0 | 0 |

Also equal: documents 868 non-deleted / 45 deleted, conflicts 107 / 4; employee documents agree 314, conflict 100, via parent 72; applicant documents 164 / 7 / 191 / 10 undeterminable; attendance documents 8 agree, 2 stored-only; conflict owners 15 live employees (86 documents, 5 all-conflicting), 4 deleted employees (14, 3), 5 live applicants (7, 0); finance 68 non-deleted: 52 agree, 14 conflict on 6 all-conflicting employees, 2 via parent of the other tenant, 1 consistent record on a soft-deleted employee; orphans 152 attendance on 3 missing employees, 4 + 6 + 3 workflow references, 1 + 1 contract references, 167 in total.

`P2A-INVENTORY-REPORTS-01` checks the six stored-report patterns (§14).

## 5. Synthetic fixture design

`phase2a-fixture.mjs` builds the data inside the harness' disposable database, after the standard fixture, with set-based inserts cloned from rows of the standard fixture (so every NOT NULL column holds a valid value). Build time about 0.5 s.

- **Tenants.** R (`p2a-redwater`, the report tenant) and O (`p2a-oakmoor`). Agencies: R, R2 (a partner agency of tenant R), O.
- **Employees (70).** 15 live and 4 deleted of tenant O (the conflict owners), 1 deleted of tenant R (the finance deleted-parent case), 4 unstamped owned by tenant R, 1 unresolved, 45 of tenant R (5 of them in agency R2).
- **Applicants (133)**, **documents (913)** and **attendance (4,919)** in exactly the categories of §4. Attendance: 30 employees × 150 days in R, 3 × 89 in O, and 152 records on 3 employee ids that do not exist. Hours cycle 8, 7.5, 6.25, NULL, 8, 4.5.
- **Finance (69).** Amounts cycle through 0.00, 1250.50, −0.01, 0.01, 0.10, 0.20, 12345678.91, 99999999.99, −1250.50, 10.50, 0.30, 1500.00; deductions include NULL; currencies EUR, USD, ILS.
- **Orphans other than attendance** (4 candidate workflow assignments, 6 stage approvals, 3 employee workflow assignments, a contract on a missing document, a contract on a missing employee) are inserted with `session_replication_role = replica` in the disposable database. No DDL; no constraint is dropped or disabled.
- **Personas.** Platform creator (System Admin with a `platform_admins` OPERATOR row), platform SUPPORT and SUPER, a platform principal whose tenant role is Recruiter, a System Admin without platform authority (two of them), HR Manager, Finance, Recruiter, Read Only, a partner-agency HR Manager, an HR Manager of tenant O, a multi-tenant HR Manager (R and O), a user without any membership. Agency grants: one employee granted to R2 with `canView = true`, one with `canView = false`.
- **Stored reports.** R1 … R6 reproduce the six inventory patterns (§14); R7 is a test-only tenant finance report owned by the Finance user.
- Identifiers are SHA-256 derived from fixed labels (`tw-phase2a:…`); names, numbers and references are fictional (`P2A-…`). Dates start in 2041.

## 6. Assumptions and evidence limitations

1. **Reproduced, not measured.** Every figure of the restored database comes from the supplied aggregate. The fixture reproduces counts and categories, not the real values, names, dates, distributions or report column lists.
2. **Report columns.** The inventory gives source, tenant, visibility, sharing, filters and grouping, not the column lists. The synthetic reports use typical columns of each source. A real stored column the registry does not know cannot be tested here.
3. **Historical engine wiring.** The `1a0280f` service runs against today's helpers in `dist` (Prisma client, money formatting, registry). Its query building, access rules and paging are its own. Differences that stem only from helpers it imports are not visible.
4. **Historical access.** The historical service is called in-process; its HTTP stack (guards of that time) is not rebuilt. Access rules are compared at the service level (§7).
5. **Safe runtime.** Called directly with a request context, never through the flag (authorization §4 C). It is therefore tested, not "NOT TESTED".
6. **Non-synthetic rows.** The standard fixture holds 2 finance records of other tenants, which appear in every unscoped view. Counts in this document are synthetic rows; totals including other rows are those of test 79 run alone (70). In the regression run, earlier test files add their own records first, so the unscoped totals in `phase2a-tests-result.txt` are larger (104); the synthetic counts are identical.
7. **One instance, one PostgreSQL version** (the harness' installed version). The 16 and 18.3 matrix of the full gate was not re-run (§19, limitations).

## 7. Historical engine behaviour (`1a0280f`)

Loaded by `historical-engine.mjs`: `git show 1a0280f:backend/src/reports/reports.service.ts`, transpiled with TypeScript (CommonJS), relative imports pointed at today's build. Provenance in §2 and in the evidence.

| Aspect | Historical behaviour (read from code, confirmed by tests) |
|---|---|
| Tenant scope | **None.** `WHERE` holds `deletedAt IS NULL` and the report's filters. Every caller of a report sees every tenant's rows. |
| Caller | `executeReport(report, opts)` takes no caller; results are caller-independent. |
| Finance report | 68 synthetic records (70 with the 2 seed rows): `P2A-A01-HISTORICAL-68`. |
| Run limit | `clampRunLimit` caps at 1,000. The export asks for 50,000 and is therefore capped at 1,000 rows. |
| Export permission | Export does not call `assertSourcePermitted` (run does). |
| Access | Owner always; a share or `PUBLIC_IN_TENANT` only within the same tenant. |
| Grouping | A grouped report without an explicit sort fails: SQL 42803 (`createdAt must appear in GROUP BY`), HTTP 500. Measured in `P2A-B02`. |
| Orphan attendance | Returned as ordinary rows (4,919, the 152 orphans included). |
| Joined documents | `LEFT JOIN` without tenant term: every document of every tenant joins. |

## 8. Candidate default engine behaviour (flag OFF)

| Aspect | Default engine |
|---|---|
| Tenant scope | `reportTenantOf(caller)`: no scope (`null`) for platform authority (`agencyIsSystem === true`, a `platform_admins` row at the required level); otherwise the caller's selected tenant, or 403 `REPORT.TENANT_REQUIRED`. |
| Ownership | `consistent(stamp, owner)`: the stored tenant when it agrees with the owner's, the owner's when the row is unstamped, a conflict marker that matches no tenant when they disagree (REV-045, BD-09 read-time attribution). |
| Joined tables | Tenant term in the `ON` clause, so a parent stays when its joined rows are excluded. |
| Agency scope | None (PR-03 (a) applies to the safe runtime only). |
| Orphan attendance | Excluded from the rows by a parent-exists term; counted separately (`REPORT.HISTORICAL_ORPHANS_SEPARATE`); the unscoped view adds `withoutTenantOwnership`. |
| Grouping | Works with or without a sort (RP-D3). |
| Export | Report access check, source permission check, per-format cap, confidential-locator sanitizing, Phase 1 money format. |

## 9. Candidate safe implementation behaviour (direct invocation)

`executeReportTenantSafe(report, opts, caller, cap)` inside `withRequestContext({ requestId, tenant, user })`, with flags injected OFF (`tenantSafeReportsEnabled() = false`, `tenantContextRequiredForSafeReports() = true`). The method does not consult the flag itself.

| Aspect | Safe runtime |
|---|---|
| Tenant scope | Always the context tenant, **platform callers included**. No tenant context → 400 `REPORT.TENANT_CONTEXT_REQUIRED`. |
| Ownership | Same `consistent(stamp, owner)` rule as the default engine (PR-02 (a)). |
| Agency scope | PR-03 (a) list parity: a non-platform caller with an agency sees own-agency employees plus `canView` grants, own-agency applicants. |
| Orphan attendance | Excluded, counted separately (0 within a tenant: orphans have no tenant). |
| Grouping | Refused (`REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED`, RP-D6). |

## 10. Financial compatibility analysis

| Caller (finance report) | Historical | Default (flag OFF) | Safe (direct) | Test |
|---|---|---|---|---|
| Platform creator (OPERATOR), report tenant R | 68 | **68** (HTTP and in-process) | 52 | A01, A02, A11, PD-1 |
| Platform SUPPORT / SUPER, tenant R (preview of the same definition; the stored private report itself answers 404) | 68 | 68 (70 with the seed rows) | 52 | F01, A09, A11 |
| System Admin without platform authority | 68 | **52** | 52 | A07 |
| Finance, HR Manager, partner-agency HR, multi-tenant HR in R | 68 | **52** | 52 | A03, F01 |
| HR Manager of tenant O; multi-tenant HR switched to O | 68 | **2** | 2 | A05, F01 |
| Recruiter, Read Only (no `finance:read`); platform principal with a Recruiter role | 403 run | 403 `REPORT.SOURCE_FORBIDDEN` | — | A08, F01 |
| User without a tenant membership | 68 | 403 `TENANT.ASSOCIATION_REQUIRED` | 400 `REPORT.TENANT_CONTEXT_REQUIRED` | F01, A11 |

What the 16 records outside the 52 are:
- **14 conflict records**: stored with tenant R, owned by employees of tenant O. They reach no tenant-scoped caller of either tenant (`P2A-A04`). Only the unscoped platform view (and the historical engine) returns them.
- **2 records of the other tenant**: unstamped, owned by tenant-O employees. They are attributed to O and returned to tenant-O callers only, also after a tenant switch over HTTP (`P2A-A05`).
- **The record on a soft-deleted employee** stays in every engine and scope; there is no parent-based exclusion for finance, historically or now. The soft-deleted financial record itself is excluded everywhere (`P2A-A06`).

Further results:
- **Role name is not authority.** "System Admin" without a `platform_admins` row is scoped (52) and cannot run the creator's private report (`P2A-A07`, BD-01).
- **Platform authority does not bypass source permissions** (`P2A-A08`, SEC-08).
- **Private report** R6: get, run and export answer 404 for every user except its creator, platform SUPPORT and SUPER included; it is not listed for them (`P2A-A09`).
- **Run and export agree.** Creator Excel export: 68 synthetic rows (70 in total), the same set as run, no duplicate. Finance user's R7 export: exactly the 52 records of its run (`P2A-A10`).
- **Exact decimals.** Every amount of §5 (0, positive, negative, NULL, 0.01, 0.10, 0.20, 12345678.91, 99999999.99, three currencies) is returned exactly by all three engines and over HTTP; NULL stays NULL (`P2A-B01`).
- **Totals per currency** are exact sums of the visible records per currency, never across currencies: 52 records tenant-scoped, 68 historical and platform (`P2A-B02`, with an explicit currency sort; see §19 P2A-F4 for the historical no-sort failure).
- **Paging** in pages of 7 returns 52 distinct records with a constant total; per-currency sums over the pages equal the sums over the whole result (`P2A-B04`).

## 11. Document ownership analysis

`employees_documents`, `applicants_documents`, `documents_with_type`. For each, the test computes the expected parent and joined-document sets **from the database** with the ownership rule and compares them with the engine output id by id (`P2A-C01` … `C03`).

| Source, caller | Default | Safe | Expected = observed |
|---|---|---|---|
| employees_documents, System Admin R | 49 parents | 44 parents (PR-03 (a): agency R2 employees excluded for an agency-R caller) | yes, parents and documents |
| employees_documents, HR Manager O | 15 parents | 15 | yes |
| applicants_documents, HR Manager R | 108 parents | 108 | yes |
| applicants_documents, HR Manager O | 21 parents | 21 | yes |
| documents_with_type, System Admin R | 375 | 375 | yes |
| documents_with_type, HR Manager O | 11 | 11 | yes |

- **LEFT JOIN.** Parents whose documents are all excluded stay, with empty document columns. This covers the **5 live employees whose documents all conflict**: they are employee rows of tenant O; their 86 conflicting documents (stored with R) reach no tenant-scoped caller.
- **Joined filter.** With a filter on the joined documents, every engine applies it the same way: a parent without a matching document is not returned (28 parents in the historical engine, the unscoped default and both tenant engines; `P2A-C04`). Without the filter the parent stays.
- **Parent disappearance.** Documents of deleted employees and of the 2 deleted unresolved applicants never appear through a joined source (the parent row is excluded by `deletedAt`); documents of the 3 unresolved owners (`appUndeterminable`) carry no tenant and reach no tenant-scoped caller.
- **BD-10.** For the partner-agency HR user, the documents a report joins for a granted employee (9) are a subset of what the documents list shows the same user (9). Report sharing and agency grants never widen document access. Agency Manager and Agency User have neither `reports:read` nor `documents:read` (`P2A-C05`).

## 12. Historical attendance and orphan analysis

| Caller (attendance) | Historical | Default | Safe |
|---|---|---|---|
| Platform creator | 4,919 rows (orphans as rows) | 4,767 rows + orphan summary: count **152**, hours 870, `withoutTenantOwnership` 152 | 4,500 (tenant R), orphans 0 |
| HR Manager R | 4,919 | 4,500, orphans 0 | 4,500, orphans 0 |
| HR Manager O | 4,919 | 267, orphans 0 | 267, orphans 0 |

- The 152 orphan records stay **unchanged** in the database (checked by fingerprint, §16).
- They are never attributed to an employee, never shown as rows, never counted in employee totals, never used for payroll (doc 100 F-4). The explanation text `REPORT.HISTORICAL_ORPHANS_SEPARATE` accompanies the count.
- No replacement parent is created for a missing employee; the tenant preview over HTTP counts 4,500 records and no orphan (`P2A-E02`).
- Within a tenant the count is 0 because an orphan has no owner and therefore no tenant; the unscoped platform view is where they are accounted for. This is the approved F-4 behaviour; whether a tenant administrator should also see an "unattributed records exist" notice is not part of any decision and is not proposed here.
- The other 15 orphan references (workflow assignments, stage approvals, contracts) are preserved unchanged; no report source reads them.

## 13. Authorization and tenant isolation results

HTTP persona matrix (`P2A-F01`): `POST /reports/preview` with the definition of the finance report and of two document reports, so that the source and tenant rules are measured independently of stored-report access (which §14 and `P2A-A09` cover); plus the export permission on the Finance user's report R7.

| Persona | Finance preview | Notes |
|---|---|---|
| Platform creator, SUPPORT, SUPER | 201, 70 rows (68 + 2 seed) | unscoped |
| System Admin (no platform), tenant admin, HR, Finance, partner-agency HR, multi-tenant HR in R | 201, 52 | |
| Multi-tenant HR switched to O, HR of O | 201, 2 | |
| Recruiter, Read Only, platform principal with Recruiter role | 403 `REPORT.SOURCE_FORBIDDEN` | |
| No membership | 403 `TENANT.ASSOCIATION_REQUIRED` | |
| Finance on employees_documents / documents_with_type | 403 `REPORT.SOURCE_FORBIDDEN` | no `documents:read` |
| Recruiter employees_documents; Read Only documents_with_type | 201, 374 / 375 | |
| Read Only and Recruiter export | 403 | no `reports:export` |

- **Sort, filter, page** never widen a tenant view: a tenant-O caller filtering or sorting by tenant-R values, or paging past its rows, gets only tenant-O rows, with totals that match (`P2A-F02`).
- **PR-03 list parity** holds for the partner-agency HR user: safe employees report = employee list endpoint (own agency + `canView` grant) (`P2A-F03`).
- **Default engine agency scope** (`P2A-F04`, OBSERVED): the same user sees 49 employees in the default engine and 6 in the safe runtime (PD-4).

## 14. Stored report compatibility

| Pattern (inventory §3.1) | Synthetic report | Result |
|---|---|---|
| 1. applicants_documents, private, no tenant | R1 (platform creator) | runnable by its creator only; listed only for it (`P2A-D01`) |
| 2. documents_with_type, private, no tenant, one filter (entity type = EMPLOYEE) | R2 (System Admin) | same; the filter applies (375 / 11 rows) |
| 3. employees, private, no tenant | R3 (platform creator, sort lastName ASC) | same; the user sort is applied identically by the historical and default engine (`P2A-D03`) |
| 4. employees_documents, private, no tenant | R4 (System Admin) | same |
| 5. employees, tenant R, shared, additional sharing | R5 (System Admin; shares to a same-tenant reader, a tenant-O user, two multi-tenant users) | same-tenant reader runs it (tenant-R rows only); multi-tenant reader runs it in R, not after switching to O; the cross-tenant share row grants no run; unshared same-tenant users get 404 (`P2A-D02-SHARED-REPORT`). The cross-tenant share row does list the report (PD-2). |
| 6. finance, tenant R, private, no shares, filters or grouping | R6 (platform creator) | 68 for its creator, 404 for everyone else (`P2A-A02`, `A09`) |

- The four untenanted reports keep `tenantId` NULL: nothing stamps them (`P2A-D01`, G01).
- Definitions (reports, columns, filters, sorting, shares) have the same fingerprint before and after every run and export (`P2A-D03`).
- The finance report's default order is the historical one (`createdAt DESC`).

## 15. Export compatibility

- **Excel**: money cells are native numbers, number format `0.00`, exact stored value; NULL is an empty cell (`P2A-B03`).
- **Word**: amount cells hold the exact two-decimal text, right-aligned (`P2A-B03`).
- **PDF**: produced for the same records (`P2A-B03`).
- **Row sets**: export = run (68 / 52), no duplicate (`P2A-A10`); orphan attendance is never exported as rows (`P2A-E02`).
- **Permission**: export requires `reports:export` and the source permission; Read Only and Recruiter get 403 (`P2A-F01`). This is stricter than `1a0280f`, whose export skipped the source permission (§7, P2A-F5).
- **Cap**: current per-format caps (Excel/PDF 10,000, Word 1,000; RP-D4b) are above the historical effective cap of 1,000; no synthetic report reaches either.

## 16. Data preservation evidence

`P2A-G01` runs last. A snapshot is taken after the fixture is built and before the first test (the fixture lies outside the measurement window) and again after every other test:

| Measured | Before = after |
|---|---|
| Schema metadata: columns, types, nullability, defaults, constraints with validation state, indexes, triggers, enums, sequences | 3,227 items; equal before and after in both runs (SHA-256 `05d1f8d8…` test 79 alone, `9c0d029b…` regression run) |
| Full-row SHA-256 and count of 27 tables (tenants, agencies, employees, applicants, documents, financial and attendance records, compliance alerts, vehicles, maintenance, the five report tables, agency grants, memberships, membership roles, platform admins, the three workflow tables, contracts, roles, role permissions, permissions, document types) | every hash equal: 6,846 rows (test 79 alone), 6,969 rows (regression run) |
| Tenant stamps, amounts, orphan references, report definitions and `deletedAt` of every synthetic row | equal |

Two runs were measured: test 79 alone on a fresh fixture, and the regression run of files 28, 52, 60, 73 … 79 on another fresh fixture, where the earlier files leave their own rows and objects behind before test 79 starts (hence the different hashes and counts, and 104 instead of 70 finance rows in the unscoped view; the 68 synthetic records are the same). In each run, before = after. Per-table hashes of the regression run: `evidence/phase-2a/phase2a-results.json` (`preservation`). NC-137 (a tenant backfill) and NC-138 (a timestamp touch on export) show the check detects a change (§17).

## 17. Negative-control results

Each control edits a disposable copy of the compiled application (`dist`), starts a fresh fixture, runs test file 79, and reverts by discarding the copy. The source tree and every pre-existing database stay untouched. A control counts as CAUGHT only when the edit was applied (its anchor found exactly once) and an expected test failed.

**Result: 18 of 18 CAUGHT** (0 NOT_CAUGHT, 0 NOT_APPLIED). After the 18 runs the runner re-ran test file 79 on the authoritative, never-mutated build: 31 PASS, 3 OBSERVED, green. The tree hash of `dist` was the same before and after (`cd30ee7ec3a504d2…`, 1608 files); all copies were disposed.

| ID | Required mutation (authorization §NC) | Edit on the disposable copy | Behaviour change observed | Caught by | Verdict |
|---|---|---|---|---|---|
| NC-121 | 1 tenant predicate removed | tableTenantPredicate returns no predicate (tenant callers become unscoped) | `[TENANT_52] FIN: 70 rows, total 70 {"missing":0,"extra":18}` | `P2A-A03-DEFAULT-TENANT-52` | **CAUGHT** |
| NC-122 | 2 ownership conflict check removed | the consistency expression becomes COALESCE(stamp, owner): conflicting rows count for their stamp | `[TENANT_52] FIN: 66 rows, total 66 {"missing":0,"extra":14}` | `P2A-A03-DEFAULT-TENANT-52`, `P2A-A04-CONFLICTS-EXCLUDED` | **CAUGHT** |
| NC-123 | 3 platform authority from role name | reportTenantOf also treats the role name "System Admin" as platform authority | `[PREVIEW_TOTAL_52] TADMIN: total 70` | `P2A-A07-ROLE-NAME-NOT-PLATFORM` | **CAUGHT** |
| NC-124 | 4 cross-tenant financial record included | the default engine also admits every row whose stored tenantId is NULL, whoever owns it | `[TENANT_52] FIN: 54 rows, total 54 {"missing":0,"extra":2}` | `P2A-A05-OTHER-TENANT-EXCLUDED` | **CAUGHT** |
| NC-125 | 5 platform rows wrongly excluded | reportTenantOf ignores platform authority (platform callers are scoped to their selected tenant) | `[DEFAULT_PLATFORM_68] HTTP: 52 {"missing":16,"extra":0}` | `P2A-A02-DEFAULT-PLATFORM-68` | **CAUGHT** |
| NC-126 | 6 missing finance:read | the finance source loses its permission requirement | `[SOURCE_FORBIDDEN] PA_REC finance preview: HTTP 201 null` | `P2A-F01-PERSONA-MATRIX` | **CAUGHT** |
| NC-127 | 7 missing documents:read | employees_documents loses its joined documents:read requirement and documents_with_type needs employees:read instead | `[DENIED] FIN employees_documents: HTTP 201` | `P2A-F01-PERSONA-MATRIX` | **CAUGHT** |
| NC-128 | 8 unauthorized private report access | any same-tenant caller with reports:read, and anyone for an untenanted report, gets RUN access | `[SYSADMIN_NO_PRIVATE] SYSADMIN run R6: HTTP 201` | `P2A-A09-PRIVATE-FINANCE`, `P2A-D01-UNSTAMPED-PRIVATE` | **CAUGHT** |
| NC-129 | 9 incorrect LEFT JOIN | a tenant-scoped join becomes an INNER JOIN | `[TENANT_VIEW_EXACT] def SYSADMIN@R: {"parentsMissing":1,"parentsExtra":0,"docsMissing":0,"docsExtra":0,"equal":false}` | `P2A-C01-EMPLOYEE-DOCUMENTS` | **CAUGHT** |
| NC-130 | 10 joined-document leakage | the joined table loses its tenant predicate | `[TENANT_VIEW_EXACT] def O_HR@O: {"parentsMissing":0,"parentsExtra":0,"docsMissing":5,"docsExtra":86,"equal":false}` | `P2A-C01-EMPLOYEE-DOCUMENTS` | **CAUGHT** |
| NC-131 | 11 duplicate financial records | the export repeats its first row | `[EXPORT_SET] CREATOR R6: 69 synthetic rows {"missing":0,"extra":0}` | `P2A-A10-RUN-EXPORT-PARITY` | **CAUGHT** |
| NC-132 | 12 decimal precision loss | the default engine turns every Decimal into a single-precision float | `[EXACT_AMOUNT] def P2A-PR-001 employeeOrAgencyPaidAmount: got 0.20000000298023224, stored 0.20` | `P2A-B01-EXACT-DECIMALS` | **CAUGHT** |
| NC-133 | 13 incorrect monetary formatting | Excel money cells get a one-decimal grouped format | `[NUMFMT] P2A-PR-001 companyDisbursedAmount: numFmt #,##0.0` | `P2A-B03-EXPORT-FORMAT` | **CAUGHT** |
| NC-134 | 14 unauthorized export | export skips the report access check | `[PRIVATE_DENIED] HR export: HTTP 201` | `P2A-A09-PRIVATE-FINANCE` | **CAUGHT** |
| NC-135 | 15 incorrect orphan attribution | the parent-exists term is always true: orphan records become ordinary rows | `[ROWS_EXACT] def CREATOR@R: 4919 vs 4767` | `P2A-E01-ATTENDANCE-ORPHANS` | **CAUGHT** |
| NC-136 | 16 silent exclusion of historical attendance from orphan accounting | the separate orphan count is always 0 | `[PLATFORM_ORPHAN_SUMMARY] def CREATOR: {"count":0,"workingHours":870,"explanationCode":"REPORT.HISTORICAL_ORPHANS_SEPARATE","explanation":"Historical attendance record…` | `P2A-E01-ATTENDANCE-ORPHANS` | **CAUGHT** |
| NC-137 | 17 unauthorized tenantId backfill | run back-fills attendance_records.tenantId from the employee | `[ROWS_UNCHANGED] changed: attendance_records 4924→4924` | `P2A-G01-NO-DATA-OR-SCHEMA-CHANGE` | **CAUGHT** |
| NC-138 | 18 unintended data modification | export moves updatedAt of every exported financial record by one millisecond | `[ROWS_UNCHANGED] changed: financial_records 71→71` | `P2A-G01-NO-DATA-OR-SCHEMA-CHANGE` | **CAUGHT** |

Each mutation executed: its anchor was found exactly once in the copy (otherwise the runner reports NOT_APPLIED), and the "behaviour change" column quotes the first failing assertion of the mutated run. Every mutation was removed by discarding its copy.

Evidence: `evidence/phase-2a/phase2a-negative-controls-result.txt`.

## 18. Detailed compatibility matrix

Abbreviations: Hist = historical engine `1a0280f`; Def = default engine, flag OFF; Safe = safe runtime, direct call. Row counts are synthetic rows (unscoped views add the 2 seed finance rows). "Excluded by" counts the rows a tenant-scoped engine drops relative to the historical result. Evidence: test id in `tests/79-…`, results in `evidence/phase-2a/`.

| # | Report source | User authority | Selected tenant | Hist expected | Hist observed | Def observed | Safe observed | Excl. ownership conflict | Excl. tenant scope | Excl. agency scope | Excl. permissions | Excl. orphan policy | Export rows | Financial precision | Classification | Explanation | Evidence |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | finance (R6) | platform OPERATOR, creator | R | 68 | 68 | 68 | 52 | Def 0 / Safe 14 | Def 0 / Safe 2 | 0 | 0 | 0 | 68 (Excel) | exact | **PASS — approved historical preservation** (Def); Safe: **BLOCKED — PD-1** | unscoped platform view kept with the flag OFF | A01, A02, A10, A11, PD-1 |
| 2 | finance (R6) | platform SUPPORT, SUPER (not creator) | R | 404 | 404 (owner-only access) | 404 | — | — | — | — | — | — | 404 | — | PASS — identical approved behavior | private report: creator only | A09 |
| 3 | finance (R6) | any non-creator (tenant users, other tenant) | R / O | 404 | 404 | 404 | — | — | — | — | — | — | 404 | — | PASS — identical approved behavior | | A09 |
| 4 | finance (R7) | Finance (`finance:read`) | R | 68 | 68 (caller-independent) | 52 | 52 | 14 | 2 | 0 | 0 | 0 | 52 | exact | PASS — intentional security restriction (SEC-08, REV-045, BD-09) | tenant isolation and conflict rule | A03, A10, B01–B04 |
| 5 | finance | System Admin role, no platform row | R | 68 | 68 | 52 | 52 | 14 | 2 | 0 | 0 | 0 | — | exact | PASS — intentional security restriction (BD-01) | role name is not authority | A07 |
| 6 | finance | HR, partner-agency HR, multi-tenant HR | R | 68 | 68 | 52 | 52 | 14 | 2 | 0 (no agency column) | 0 | 0 | — | exact | PASS — intentional security restriction (SEC-08) | | A03, F01 |
| 7 | finance | HR of O; multi-tenant HR switched to O | O | 68 | 68 | 2 | 2 | 14 | 52 | 0 | 0 | 0 | — | exact | PASS — intentional security restriction (SEC-08) | the 2 unstamped records owned by O | A05, F01 |
| 8 | finance | Recruiter, Read Only, platform principal with Recruiter role | R | 403 | 403 | 403 | — | — | — | — | all | — | 403 | — | PASS — identical approved behavior | platform does not bypass source permission | A08, F01 |
| 9 | finance | no membership | — | 68 | 68 | 403 | 400 | — | all | — | — | — | — | — | PASS — intentional security restriction (BD-05) | | F01, A11 |
| 10 | finance, grouped by currency, no sort | platform creator | R | 3 groups | **500 (SQL 42803)** | 3 groups | refused (RP-D6) | — | — | — | — | — | — | exact sums | PASS — intentional (RP-D3 fixed a historical defect) | §19 P2A-F4 | B02 |
| 11 | employees_documents (R4) | System Admin, agency R | R | all tenants | unscoped | 49 parents | 44 parents | conflicting docs dropped, parents kept | O rows | Safe 5 (R2) | 0 | 0 | — | — | PASS — intentional security restriction (Def); Safe: PASS — approved PR-03 (a) | LEFT JOIN keeps parents | C01 |
| 12 | employees_documents | HR of O | O | all tenants | unscoped | 15 parents | 15 | 86 docs of the 5 all-conflict employees | R rows | 0 | 0 | 0 | — | — | PASS — intentional security restriction (REV-045) | 5 all-conflict employees stay, empty doc columns | C01 |
| 13 | applicants_documents (R1) | HR R / HR O | R / O | all tenants | unscoped | 108 / 21 | 108 / 21 | 7 conflict docs | other tenant | 0 | 0 | 0 | — | — | PASS — intentional security restriction | | C02 |
| 14 | documents_with_type (R2, filter EMPLOYEE) | System Admin R / HR O | R / O | all tenants | unscoped | 375 / 11 | 375 / 11 | conflicts | other tenant | 0 | 0 | 0 | — | — | PASS — intentional security restriction | | C03 |
| 15 | employees_documents with joined filter | unscoped / tenant | R | 28 parents | 28 | 28 | 28 | — | — | — | — | — | — | — | PASS — identical approved behavior | filter on joined rows applied alike | C04 |
| 16 | documents (via report) vs documents list | partner-agency HR | R | — | — | — | 9 ⊆ 9 | — | — | — | — | — | — | — | PASS — identical approved behavior (BD-10) | grants never widen document access | C05 |
| 17 | applicants_documents, documents_with_type, employees, employees_documents (R1–R4, untenanted private) | creator / others | R | creator only | creator only | creator only; 404 others | — | — | — | — | — | — | — | — | PASS — approved historical preservation | no stamping | D01 |
| 18 | employees (R5 shared) | explicit same-tenant reader; multi-tenant reader | R | all tenants (no predicate) | all tenants | tenant R rows | — | — | O rows | — | — | — | — | — | PASS — intentional security restriction | | D02 |
| 19 | employees (R5 shared) | tenant-O user with pre-existing share row | O | run 404 (same-tenant rule) | 404 | run 404, **listed** | — | — | — | — | — | — | — | — | **OBSERVED — PD-2** | metadata of a tenant-R report listed to a tenant-O user | D02, PD-2 |
| 20 | employees (R3, sort lastName) | creator | R | historical order | same | same order | — | — | — | — | — | — | — | — | PASS — identical approved behavior | definitions unchanged | D03 |
| 21 | attendance | platform creator | R | 4,919 | 4,919 | 4,767 + summary 152 / 870 h | 4,500 | 0 | Safe 267 | 0 | 0 | 152 (reported separately) | — | — | PASS — approved historical preservation (doc 100 F-4) | orphans preserved, never attributed | E01, E02 |
| 22 | attendance | HR R / HR O | R / O | 4,919 | 4,919 | 4,500 / 267 | 4,500 / 267 | 0 | other tenant | 0 | 0 | 152 (not visible in a tenant) | — | — | PASS — intentional security restriction | orphans have no tenant | E01 |
| 23 | employees | partner-agency HR | R | all tenants | unscoped | 49 | 6 | — | O rows | Safe 43 | — | — | — | — | **OBSERVED — PD-4** | default engine has no agency scope | F04, PD-4 |
| 24 | employees | tenant-O caller with tenant-R sort/filter/page values | O | — | — | tenant-O rows only | tenant-O rows only | — | — | — | — | — | — | — | PASS — intentional security restriction | | F02 |
| 25 | employees | partner-agency HR (safe vs list) | R | — | — | — | = list | — | — | — | — | — | — | — | PASS — approved PR-03 (a) | | F03 |
| 26 | all | all | all | — | — | no change | no change | — | — | — | — | — | — | — | PASS — no data modification | §16 | G01 |

No row is classified FAIL. NOT TESTED: none of the authorized groups; limitations in §6.

## 19. Risks and unresolved findings

| ID | Severity | Affected functionality | Current behaviour | Expected behaviour | Business impact | Security impact | Recommended solution | DB change? | Application-only? | Approval |
|---|---|---|---|---|---|---|---|---|---|---|
| P2A-F1 (PD-1) | **P1** (only if the safe runtime is enabled; none while the flag is off) | Finance and every report of a platform caller on the safe runtime | Safe runtime scopes a platform caller to the selected tenant: the creator sees 52, not 68; the 14 conflict records then reach nobody through reports | The product owner's expectation for the creator is 68 with the flag OFF (met). For the safe runtime no rule is decided | Platform reconciliation of conflict records impossible through reports once the flag is on | Restricting is the safer choice; keeping 68 preserves today's platform view | Decide PD-1 before enabling the flag. Option (b) would be a bounded change to the safe runtime's tenant term for platform callers | No | Yes | Product owner (PD-1) |
| P2A-F2 (PD-2) | **P2** | `GET /reports` list | A report shared with a user of another tenant (pre-existing share row; new ones are refused with `REPORT.SHARE_CROSS_TENANT`) is listed to that user with its definition; run, preview and export are refused | The list applies the same tenant fence as run | A foreign report appears in the list and fails when opened | Metadata disclosure (report name, source, columns, filters) across tenants; no data rows | Add the same-tenant condition to the list query (option (b)); leave share rows untouched | No | Yes | Product owner (PD-2) |
| P2A-F3 (PD-4) | **P2** | Employee and applicant reports of agency-bound non-platform users, flag OFF | Default engine: no agency restriction (49 employees for the partner-agency HR user); safe runtime: list parity (6) | Undecided for the default engine; PR-03 (a) decided it for the safe runtime only | Enabling the flag changes what agency users see; the default engine differs from the list pages today | Default engine shows agency users employees the lists hide (same tenant only) | Decide PD-4: keep (a) or apply PR-03 (a) to the default engine too | No | Yes | Product owner (PD-4) |
| P2A-F4 | P3 (historical, fixed) | Grouped report without an explicit sort | `1a0280f`: HTTP 500 (SQL 42803). Current default engine: works | Works | None now; a stored grouped report that failed historically works today | None | None (RP-D3 already fixed it) | No | — | None (information) |
| P2A-F5 | P3 (historical, fixed) | Export | `1a0280f`: no source-permission check; effective cap 1,000 rows. Current: permission checked; per-format caps | As current | A user who could export a source without its permission historically cannot now (intended) | Historical gap closed | None | No | — | None (information) |
| P2A-F6 | P3 (information) | Orphan accounting in a tenant | The 152 orphan records appear only in the unscoped platform summary; a tenant caller sees count 0 | As decided (doc 100 F-4): orphans have no tenant | Tenant administrators are not told that unattributed historical records exist | None | No change proposed | No | — | None |

Risks and limitations:
- The results rest on a reproduction of aggregates (§6). A real report column, filter value or data shape the inventory does not describe may behave differently. The restored-database review the product owner conducts independently remains the check against real data.
- PostgreSQL 16 / 18.3 matrix and the full release gate were not re-run for this phase (no application change; §21 lists what ran).
- The historical engine runs with today's helpers (§6.3).

## 20. Required product-owner decisions

| ID | Question | Alternatives | Recommendation (proposal only) | Blocks |
|---|---|---|---|---|
| PHASE2A-PD-1 | What should a platform caller see in a report on the safe runtime? | (a) the selected tenant only, by the ownership rule: 52 (current implementation); (b) the default engine's unscoped view: 68 | (a) if platform reconciliation of conflict records is done outside reports; otherwise (b). Needed before the flag is enabled anywhere | Enabling `TENANT_SAFE_REPORTS_ENABLED` |
| PHASE2A-PD-2 | Should a pre-existing cross-tenant share row list the report? | (a) yes, as today (listed, not runnable); (b) the list applies the run's tenant fence | (b): application only, no data touched | A list-query change (separate authorization) |
| PHASE2A-PD-4 | Should the default engine apply the PR-03 agency scope? | (a) no agency restriction in the default engine (today); (b) the same list parity in both engines | Decide together with PD-1, as both define what the flag change alters | Enabling the flag; any default-engine change |

PD-3 was a probe of BD-10 and was withdrawn: the test showed BD-10 is preserved (`P2A-C05`), so no decision is needed.

## 21. Recommended next phase

1. Product-owner decisions PD-1, PD-2, PD-4.
2. The product owner's independent restored-database review, comparing its real counts with §10 – §12 (68 / 52 / 2, 4,767 + 152, the document parent counts per source).
3. Only after separate authorization: a bounded application-only change for the chosen options (Phase 2B or another phase), with its own negative controls and the full release gate on PostgreSQL 16 and 18.3.

Nothing of the above is started.

What ran in this phase:

| Check | Result |
|---|---|
| Test file 79 alone, fresh fixture | 34 tests: 31 PASS, 3 OBSERVED, 0 FAIL |
| Regression: security files 28, 52, 60, 73, 74, 75, 76, 77, 78, 79 on a fresh fixture | 138 tests: 135 PASS, 3 OBSERVED (the Phase 2A probes), 0 FAIL; files 28 … 78 unchanged at 104/104 PASS |
| Negative controls NC-121 … NC-138 | 18/18 CAUGHT; unmutated rerun green; `dist` unchanged |
| Backend `tsc --noEmit` | exit 0 |
| `saas:validate` | all 6 suites pass (`reports-scaffolding` 41) |
| Static checks (release-gate step 6) | 28/28 PASS, API-error localization 183/183 |
| Mutation-body guard | OK |
| `node --check` of every changed test file | OK |
| Manifest | regenerated: 947 tests (913 + 34) |

Not run, because this phase changes no application, frontend, schema or dependency file, and the full release gate would run steps outside the authorized scope: frontend type check and build, the complete Profile A and Profile B suites, browser checks, legacy harnesses, migrations, backup/restore, private storage, dependency audit, the PostgreSQL 16 / 18.3 matrix. Evidence: `evidence/phase-2a/validation-result.txt`.

## 22. Explicit confirmation of prohibited actions not taken

- No production database, restored production database or customer database was connected to or accessed. No credentials were requested. No production record was downloaded, uploaded or inspected.
- No existing database or data directory was reused or modified; every database was a fresh disposable instance, removed with its build.
- The Prisma schema, migrations, tables, columns, types, constraints, indexes and triggers are unchanged. No reconciliation ran.
- No backfill, correction, update, deletion, reassignment or re-creation of historical records; no tenantId changed; no orphan repaired; no stored report definition altered (all inside synthetic data, verified by §16).
- No application code, authentication, authorization, report engine or Phase 1 export code changed. No financial calculation changed.
- `TENANT_SAFE_REPORTS_ENABLED` stays disabled; no feature flag, runtime configuration or deployment configuration changed.
- No dependency, package lock, security residual register or release manifest changed.
- Nothing merged, deployed, published or released; no production workflow triggered; PR #1 stays open, draft and unmerged.
- Phase 2B or any later phase not started.
