# 105 — Report engine parity review: tenant-safe runtime vs legacy engine

| | |
|---|---|
| Status | Review for product-owner decision. **PR-01, PR-04 and PR-05 approved 2026-12-17 ("Fix PR-01 PR-04 PR-05", option (a) each) and implemented (§8). PR-02 approved 2026-12-18 ("Fix PR-02 only", option (a)) and implemented (§9). PR-03 approved 2026-12-18 ("Implement PR-03 (a)", list parity) and implemented (§10). PR-06 (a) and PR-07 (a) approved 2026-12-18 and implemented; PR-08 recorded only (§11).** Every finding is now decided. The flag `TENANT_SAFE_REPORTS_ENABLED` stays off. |
| Requested | "Start parity review", 2026-12-17: the review recommended by `104` §17.5 before the safe runtime is enabled anywhere. |
| Code reviewed at | `4738f2e` (doc 104 RP-D8) |
| Database policy | A review only. It reads code and runs both engines on the synthetic fixture. No schema, migration, stored report or production data is touched (DB-01 … DB-07). The options in §5 are all application code. Where an option would need data changes (the BD-09 backfill), it is marked as excluded by the additive-only policy. |
| Evidence | `evidence/report-parity/`: `registry-diff.cjs` and its output `registry-diff-result.txt` (static comparison of the two source registries); `engine-differential-result.txt` (test 77 on a fresh fixture); `nc83-negative-control-result.txt`. Synthetic data only. |

## 1. Summary

The two engines agree on what matters most:
- Both keep every report inside the caller's tenant. Test 77 runs all 24 READY sources in both engines and finds no row of another tenant. NC-83 shows the check catches a legacy engine without its tenant predicate.
- They expose the same 24 sources with the same joins.
- Every field of the safe registry exists in the legacy registry.

They differ in eight places. Three of them change **which rows** a user sees, and must be decided before the flag is enabled:

| ID | Finding | Severity | Effect if the flag were enabled today |
|---|---|---|---|
| PR-01 | The safe `agencies` source does not exclude soft-deleted agencies | High | Deleted agencies reappear in agency reports |
| PR-02 | Rows whose stored `tenantId` is NULL are hidden by the safe runtime, primary and joined | High | Historical rows disappear from reports; under the additive-only policy they can never be stamped by a release |
| PR-03 | The safe runtime restricts every user with an agency to that agency's rows, on 14 sources | High | Reports shrink, for platform users too; differs from both the legacy reports and the list pages |
| PR-04 | A stored column the safe registry does not know fails with HTTP 500 | Medium | Stored `agencies` reports with `contactPerson` fail |
| PR-05 | Column headings come from the registry, not from the report | Medium | Custom headings are lost on screen and in every export |
| PR-06 | Column types differ (`uuid`/`string`, `decimal`/`number`) | Low | None visible today: the screen formats only `date` specially |
| PR-07 | `employees_documents` has a safe-only default sort | Low | Unsorted reports of that source come back in another order |
| PR-08 | `agencies` and `compliance_alerts` default columns and one `hideByDefault` differ | Low | None: the report builder reads the legacy registry |

Two differences were already known and are decided (`104` §17.2, RP-D6): stricter filter validation (400 instead of a silently skipped filter) and the refusal of grouped reports in the safe runtime.

## 2. Method

1. **Static comparison** (`registry-diff.cjs`). The legacy registry `SOURCE_DEFS` is read from `src/reports/reports.service.ts` (it is not exported, so the script transpiles that object literal). The safe registry `TENANT_SAFE_SOURCES` is loaded from the build. For every source, the script compares structure, joins, fields, columns, types, labels, `hideByDefault`, `defaultColumns`, the safe-only restrictions and the scope.
2. **Code reading** of both execution paths:
   - `executeReport` and `report-tenant-scope.ts` (legacy);
   - `executeReportTenantSafe`, `compose-sql.ts` and `where-builder.ts` (safe);
   - the auth bridge that builds the safe runtime's `UserContext`;
   - the list services the reports should agree with: employees, applicants, agencies and vehicles.
3. **Behavioural differential**: new test 77, `77-doc105-engine-parity.test.mjs`. Both engines run in-process, as in tests 75 and 76, against the fixture database, with planted rows:
   - an employee per agency of tenant A;
   - an employee whose stored `tenantId` is NULL (its agency is in tenant A);
   - an employee of agency A1 granted to agency A2 with `canView`;
   - a document whose stored `tenantId` is NULL;
   - a live and a soft-deleted agency;
   - an employee of tenant B.

   One security test checks what must hold in both engines. Eight decision probes record each difference as OBSERVED, without passing or failing.

**Why the earlier equivalence run did not find these.** The Phase 2 equivalence harness (`SAAS_PHASE2_REPORTS_EQUIVALENCE_RESULTS.md`, PASS 17 of 17) compared id sets after wrapping the legacy query in the safe engine's own predicate (`tenantId = $tenant`, `deletedAt IS NULL`). It also ran without a `UserContext`. By construction it could not see PR-01, PR-02 or PR-03.

## 3. What holds in both engines

`D105-PARITY-SOURCES-01` (security test, PASS):
- Every READY source runs in both engines with every field the safe registry declares.
- The legacy engine returns all of those columns, which shows it knows every one of them.
- No row of either engine carries the id of a tenant-B employee, applicant, agency or document.

NC-83 removes the legacy engine's tenant predicate (every caller treated as cross-tenant). The test fails with `NO_CROSS_TENANT_ROW` (CAUGHT); unmutated it is green, and the authoritative build is unchanged.

The safe runtime keeps its tenant scope even without its first term: the REV-045 consistency terms (`TENANT_EXPR(...) = $1`) restrict the same rows a second time. That is why NC-83 mutates the legacy side.

Totals over the fixture, legacy/safe, as tenant A without a `UserContext` (from the test's notes):

| Sources | Legacy/safe | Explained by |
|---|---|---|
| `employees` and the six joined employee sources | 13/12 (`employees_documents`, `employees_documents_type`: 38/37) | The NULL-stamped employee (PR-02) |
| `documents`, `documents_with_type` | 36/35 | The NULL-stamped document (PR-02) |
| `agencies` | 3/4 | The soft-deleted agency (PR-01) |
| All other sources | Equal | — |

Every difference in the totals traces back to a planted row.

## 4. Findings

### PR-01 — Soft-deleted agencies (High)

The legacy `agencies` source excludes rows with `deletedAt` set. The safe registry sets `softDelete: false` for `agencies`, although the table has `deletedAt` (Prisma model `Agency`). Every other source has the same setting in both registries.

Observed (`D105-PARITY-SOFT-DELETED-AGENCY`): legacy `["… AG-LIVE"]`; safe `["… AG-DELETED", "… AG-LIVE"]`.

This looks like a registry mistake rather than a design choice. The joined source `employees_agencies` already excludes deleted agencies in both engines.

### PR-02 — Rows whose stored `tenantId` is NULL (High)

**Legacy** (`report-tenant-scope.ts`):
- The primary table's tenant is `consistent(stamp, owner)`.
- A row whose stamp disagrees with its owner is excluded. Otherwise the tenant is `COALESCE(stamp, owner)`.
- So a NULL-stamped row counts as its owner's tenant: an employee's agency, a document's owner, a work permit's employee, and so on.
- Joined tables are scoped the same way.
- This is the read-time attribution recorded for BD-09 (`08`: "NULL-stamped legacy rows are attributed to their owner's tenant at read time").

**Safe:**
- The first WHERE term is `<primary>.tenantId = $1`, on the stored column only. Every tenant-aware join adds `joined.tenantId = primary.tenantId` to its ON clause.
- A NULL-stamped primary row is therefore excluded.
- A NULL-stamped joined row is not joined: the parent row comes back with empty columns.

Observed:

| Probe | Legacy | Safe |
|---|---|---|
| `D105-PARITY-NULL-STAMPED-ROW` | `PA1, PA2, PGRANT, PNULL` | `PNULL` missing |
| `D105-PARITY-NULL-STAMPED-JOINED-ROW` | The document is joined | `[null]` |

**Why this matters more now.** BD-09 proposed a backfill of these stamps. Under the additive-only policy, DB-02 (data preserved exactly) and DB-05 (no backfill) exclude that from any release. So NULL-stamped rows stay NULL, and the safe runtime would hide them permanently. How many exist in production is unknown (§6).

### PR-03 — Agency restriction (High; an authorization decision)

**Safe runtime.** The auth bridge (`auth-bridge.interceptor.ts`, active when `MULTI_TENANT_ENABLED` is on) sets `UserContext.agencyIds = [user.agencyId]` for every user that has an agency. It sets `platformAdmin` from platform authority, but the agency list does not depend on it. `where-builder.ts` then adds `<agencyColumn> IN (agencyIds)` on the 14 sources with an `agencyColumn`:
- the seven `employees*` sources;
- the four `applicants*` sources;
- `vehicles`;
- `employees_agencies`;
- `agencies`, where the column is `ag.id`, so the source shows only the user's own agency.

**Legacy reports** have no agency restriction: a report covers the whole tenant.

**The list pages.** Since Phase 3.9, `agencyIsSystem` means platform authority, so every non-platform user with an agency is an "external actor" there:

| List | Non-platform user of agency X sees |
|---|---|
| Employees (`employees.service` `listWhere`) | Agency X plus employees granted to X with `canView` |
| Applicants (`applicants.service` `findAll`) | Agency X only |
| Agencies (`agencies.service`) | Agency X only for the agency-bound roles (Agency Manager, Agency User); every agency of the tenant for tenant-level roles |
| Vehicles | No agency restriction |
| Platform users | No agency restriction in any list |

Observed, employees report filtered to the planted rows (`D105-PARITY-AGENCY-SCOPE`):

| Engine | Caller | Rows |
|---|---|---|
| Legacy | Tenant A | `PA1, PA2, PGRANT, PNULL` |
| Safe | Agency A2 | `PA2` (the employees list shows `PA2, PGRANT`) |
| Safe | Agency A1 | `PA1, PGRANT` |
| Safe | No `UserContext` | `PA1, PA2, PGRANT` |

The `agencies` source for an agency-A1 user (`D105-PARITY-AGENCIES-SOURCE-AGENCY-SCOPE`) returns 3 rows in legacy and 1 in safe.

So the three behaviours all differ. The legacy report is wider than the lists for the same user: a tenant user of agency A1 can read agency A2's employees in a report but not in the employees list. That is a pre-existing inconsistency of the legacy engine, not something the safe runtime introduced.

The safe runtime is narrower than the lists in four ways:
- it ignores `canView` grants;
- it restricts vehicles;
- it restricts the agencies source for tenant-level roles;
- it restricts platform users.

By default only the tenant-level roles hold `reports:read` (System Admin, HR Manager, Compliance Officer, Recruiter, Finance, Read Only; `prisma/permissions/permission-catalog.json`). Agency Manager and Agency User do not.

### PR-04 — A stored column the safe registry does not know (Medium)

- **Legacy** leaves such a column out and runs the report.
- **Safe:** the composer throws a plain `Error("unknown column: …")`, which reaches the client as HTTP 500 with no code.

Observed (`D105-PARITY-COLUMN-UNKNOWN-TO-SAFE`):
- `agencies` with `contactPerson`: legacy returns `name, contactPerson`; safe returns 500.
- A column neither registry knows: legacy runs without it; safe returns 500.

`contactPerson` is the only field missing from the safe registry (registry diff: `missingInSafe (1)`). The report builder offers it, because it reads the legacy registry. So any stored `agencies` report that includes it, including one built from that source's default columns, would fail once the flag is on.

### PR-05 — Column headings (Medium)

- **Legacy** returns each column's stored `displayName`, which the user can edit in the builder.
- **Safe** returns the registry label.

The screen (`ReportsDashboard.tsx`) and the Excel, PDF and Word exports (`col.label`) print that heading.

Observed (`D105-PARITY-COLUMN-LABELS`): legacy `"Given name (custom)"`, safe `"First Name"`.

### PR-06 — Column types (Low)

The registry diff finds 25 type differences, all of two kinds:
- id-like fields are `string` in legacy and `uuid` in safe;
- money fields (finance amounts, job-ad salaries) are `number` in legacy and `decimal` in safe.

They change only `columns[].type` in the response. The screen formats `date` specially and nothing else, and neither kind is a date. So nothing visible changes today, but a later formatter could.

`D105-PARITY-EMPTY-COLUMNS`: a report with no stored columns returns the same 17 keys in both engines; only `id`'s type differs.

### PR-07 — Default sort of `employees_documents` (Low)

The safe source declares `defaultSort: empLastName ASC`. Legacy (and every other safe source) falls back to `createdAt DESC`, then the row key (RP-D5). A stored report of this source without sort keys would come back in another order.

### PR-08 — Builder metadata (Low)

`defaultColumns` differ for `agencies` and `compliance_alerts`, and `compliance_alerts.id` has `hideByDefault` only in legacy. The builder reads the legacy registry (`getDataSources`), so nothing changes for users. It only matters if the builder is ever switched to the safe registry.

## 5. Decisions requested

All options are application code. None touches the database.

| ID | Options | Recommendation |
|---|---|---|
| PR-01 | (a) set `softDelete: true` on the safe `agencies` source; (b) keep | **(a)**: it matches legacy and the joined source. **Approved and implemented (§8).** |
| PR-02 | (a) the safe runtime attributes NULL stamps to the owner, as legacy does. The first term becomes `(<primary>.tenantId = $1 OR <primary>.tenantId IS NULL)`; the existing consistency term `TENANT_EXPR(...) = $1` (already in every safe query) then admits a NULL-stamped row only if its owner is in the tenant. Joins get the same treatment. Never wider than legacy. (b) Keep stamp-only and accept that these rows are hidden, perhaps with a count of hidden rows like the F-4 orphan summary. (c) Keep the flag off until BD-09 is settled operationally. A backfill is not an option for a release (DB-02, DB-05). | **(a)**: the additive-only policy keeps these rows NULL, and (a) reproduces the attribution BD-09 already records. **Approved and implemented (§9)**, with the owner condition in the builder's own term as well (§9.1). |
| PR-03 | (a) **list parity**: platform users get no agency restriction. Employees: own agency plus `canView` grants. Applicants: own agency. Agencies: tenant-wide for tenant-level roles, own agency for agency-bound roles. Vehicles: tenant-wide. (b) **Tenant-wide** for every report user (legacy behaviour, wider than the lists). (c) **Own agency only** (safe today). | A product decision, tied to BD-05. (a) is the only option where a report never shows a row the same user cannot open in the corresponding list. It would also narrow reports compared with today's legacy engine, so users would notice. **Decided: (a), implemented (§10).** |
| PR-04 | (a) add `contactPerson` to the safe `agencies` source, and make an unknown column a 400 `REPORT.COLUMN_UNKNOWN` instead of a 500; (b) skip unknown columns silently, as legacy does; (c) keep the 500 | **(a)**: no stored report silently loses a column, and the one real case (`contactPerson`) works. **Approved and implemented (§8).** |
| PR-05 | (a) the safe runtime returns the stored `displayName` when there is one, else the registry label; (b) keep registry labels | **(a)**. **Approved and implemented (§8).** |
| PR-06 | (a) align the safe types to the legacy ones in the response; (b) keep; (c) align legacy to safe | **(a)** or (b): no visible effect today. **Approved: (a), response metadata only; implemented (§11).** |
| PR-07 | (a) drop the safe-only default sort; (b) keep it | **(a)**: same order in both engines. **Approved: (a); implemented (§11).** |
| PR-08 | No change while the builder reads the legacy registry | Record only. **Approved: record only, no implementation (§11.4).** |

Enabling the flag remains a separate decision after these.

## 6. What cannot be checked without production data

These counts decide how much PR-02 and PR-04 matter, and how many stored reports the stricter filter rules of `104` §17.2 would refuse. They need a **separate authorization** and the read-only Phase 7B tooling (`89`). Nothing here connects to production.
1. Rows whose stored `tenantId` is NULL, per report table (employees, applicants, documents, compliance alerts, visas, financial records, work permits, attendance, vehicles, maintenance records), and how many of them have an owner in a tenant.
2. Stored reports by data source, and among them:
   - reports with an `agencies` column `contactPerson`;
   - reports with a column, filter field or operator the safe registry does not know;
   - `between` filters without `value2`;
   - number or date filter values that do not parse;
   - grouped or aggregate reports (refused by RP-D6).
3. Users with an agency and `reports:read`, by role. This sizes PR-03.

## 7. Tests and negative control

| Test | Kind | Result |
|---|---|---|
| `D105-PARITY-SOURCES-01` | Security test | PASS |
| `D105-PARITY-SOFT-DELETED-AGENCY` | Decision probe (DOC105-PR-01) | OBSERVED |
| `D105-PARITY-NULL-STAMPED-ROW` | Decision probe (DOC105-PR-02) | OBSERVED |
| `D105-PARITY-NULL-STAMPED-JOINED-ROW` | Decision probe (DOC105-PR-02) | OBSERVED |
| `D105-PARITY-AGENCY-SCOPE` | Decision probe (DOC105-PR-03) | OBSERVED |
| `D105-PARITY-AGENCIES-SOURCE-AGENCY-SCOPE` | Decision probe (DOC105-PR-03) | OBSERVED |
| `D105-PARITY-COLUMN-UNKNOWN-TO-SAFE` | Decision probe (DOC105-PR-04) | OBSERVED |
| `D105-PARITY-COLUMN-LABELS` | Decision probe (DOC105-PR-05) | OBSERVED |
| `D105-PARITY-EMPTY-COLUMNS` | Decision probe (DOC105-PR-06) | OBSERVED |

**NC-83:** the legacy engine without its tenant predicate. CAUGHT by `D105-PARITY-SOURCES-01` (`NO_CROSS_TENANT_ROW`); unmutated green; build unchanged.

The manifest has 898 tests: 889 plus this file's 9.

When a decision in §5 is implemented, its probe becomes a security test for the decided behaviour. For PR-01, PR-04 and PR-05 this happened in §8, for PR-02 in §9.

## 8. Implementation of PR-01, PR-04 and PR-05

Approved by the product owner on 2026-12-17 ("Fix PR-01 PR-04 PR-05"), option (a) each, as recommended in §5. Application code only, in the tenant-safe runtime. The legacy engine, the database, stored reports and the flag defaults are unchanged. With the flag off, nothing a user sees changes.

### 8.1 Changes

| ID | File | Change |
|---|---|---|
| PR-01 | `saas/reports/runtime/report-sources.ts` | The `agencies` source sets `softDelete: true`. The comment that said the table has no soft-delete column, and that legacy omits it, was wrong on both counts and is replaced. |
| PR-04 | `saas/reports/runtime/report-sources.ts` | `contactPerson` (`ag.contactPerson`, `string`, label "Contact") is added to the `agencies` fields, as in the legacy registry. |
| PR-04 | `reports/reports.service.ts` (`executeReportTenantSafe`) | Before any SQL is composed, every stored column (object or bare name) is checked against the source's fields. An unknown one is refused with 400 `REPORT.COLUMN_UNKNOWN` (params `column`), localized in the six catalogs. The composer's own `Error` stays as a second line of defence. |
| PR-05 | `reports/reports.service.ts` (`executeReportTenantSafe`) | Each returned column's `label` is the stored `displayName` when it is a non-blank string, else the registry label. The screen and the Excel, PDF and Word exports print this label, because `export()` passes `executeReport`'s columns to them. |

The legacy engine still leaves out an unknown column silently. It was not part of this decision.

The registry diff after the change (`evidence/report-parity/registry-diff-after-fixes-result.txt`) shows `missingInSafe (0)` and `structural (0)`. What remains are the open PR-06 … PR-08 differences (types, one default sort, builder metadata).

### 8.2 Tests

In test 77, the three probes of these decisions became security tests:

| Test | Checks |
|---|---|
| `D105-PR01-SOFT-DELETED-AGENCY-01` | Both engines return the live planted agency and not the soft-deleted one |
| `D105-PR04-UNKNOWN-COLUMN-01` | A stored `agencies` report with `contactPerson` runs in the safe runtime and returns exactly the legacy engine's rows. An unknown column, as an object or a bare name, gets 400 `REPORT.COLUMN_UNKNOWN` |
| `D105-PR05-COLUMN-HEADINGS-01` | A custom `displayName` is the heading in both engines. A column without one, or with a blank one, gets the registry label. The Excel workbook built from the safe result contains the custom heading and not the registry label |

Run on a fresh fixture (`evidence/report-parity/engine-differential-after-fixes-result.txt`): 4 PASS, 5 OBSERVED (the open PR-02, PR-03 and PR-06 probes). The `agencies` totals now agree, 3/3. The manifest stays at 898 tests: three probes became tests.

### 8.3 Negative controls

`evidence/report-parity/pr-fixes-negative-controls-result.txt`:

| Control | Mutation | Result |
|---|---|---|
| NC-84 | `softDelete: false` on the safe `agencies` source | CAUGHT by PR-01. The PR-04 test also fails: its contact report then includes the deleted agency. |
| NC-85 | `contactPerson` removed from the safe registry | CAUGHT by PR-04 |
| NC-86 | The column check disabled (the composer's 500 returns) | CAUGHT by PR-04 |
| NC-87 | Registry labels only | CAUGHT by PR-05 |

NC-83 was rerun and is still CAUGHT. The unmutated build is green, and the authoritative build is unchanged.

### 8.4 What remains

- PR-02 (NULL-stamped rows) and PR-03 (agency restriction) are open and change which rows a user sees. *(PR-02 was implemented afterwards: §9.)*
- PR-06 … PR-08 are open (low).
- The production counts in §6 need a separate authorization.
- **The flag stays off.**

## 9. Implementation of PR-02

Approved by the product owner on 2026-12-18 ("Fix PR-02 only"), option (a) as recommended in §5. Application code only, in the tenant-safe runtime. The legacy engine, the database, stored reports and the flag defaults are unchanged; no row is stamped or otherwise written (DB-02, DB-05). With the flag off, nothing a user sees changes. PR-03 and PR-06 … PR-08 were not part of this decision and are unchanged.

### 9.1 Changes

| File | Change |
|---|---|
| `saas/reports/where-builder.ts` | `BuildContext` gains an optional `ownerTenantTerm(table, alias)`. New `attributedTenantSql(stamp, ownerTenantTerm, table, alias, param)` returns `(<stamp> = $1 OR (<stamp> IS NULL AND (<owner term>)))`. It refuses (throws) an owner term that does not end in `= $1`, contains `;`, or is missing, and a parameter that is not `$n`. With `ownerTenantTerm` set, the first WHERE term on the primary table uses it; without it, the term stays `<primary>.tenantId = $1`. |
| `saas/reports/join-builder.ts` | `renderJoin(j, aliases, attribution?)`. With attribution, the tenant part of a non-catalog structured join compares the joined row with the tenant parameter, `(<joined>.tenantId = $1 OR (<joined>.tenantId IS NULL AND (<owner term>)))`, instead of `<joined>.tenantId = <parent>.tenantId`. A free-form `on` join with attribution is refused. Catalog joins are unchanged. |
| `saas/reports/runtime/compose-sql.ts` | Passes the attribution to `renderJoin` when the context has an owner term. |
| `reports/reports.service.ts` (`executeReportTenantSafe`) | The context gets `ownerTenantTerm = consistencyTerms([{ table, alias }])[0]`, the legacy engine's own `TENANT_EXPR` rule (`report-tenant-scope.ts`). Used for the rows and the F-4 orphan count alike. |

**Why it is never wider than legacy.**
- For a NULL stamp, `TENANT_EXPR` is the owner's tenant (there is no conflict to detect), so the owner term admits the row exactly when legacy does.
- A stamped row is decided by its stamp, as before. For a join, `<joined>.tenantId = $1` is the same condition as the old `<joined>.tenantId = <parent>.tenantId`, because the parent is already in tenant `$1`.
- The adapter's consistency terms (REV-045) stay in every query, so a stamped row whose owner is in another tenant is still excluded. They are now a second guard behind the builder's own owner condition. §5 had proposed relying on them alone (`OR <stamp> IS NULL`). The builder now carries the owner condition itself, so the composer is safe on its own as well (NC-91 below).
- Stamp-only tables (`agencies`, `workshops`, `workflows`, `job_ads`) have the stamp as their `TENANT_EXPR`, so a NULL-stamped row of theirs stays excluded, as in legacy. A table with no `TENANT_EXPR` (`document_types`) is only ever a catalog join; an owner term for it would be refused.
- F-4 attendance orphans stay stamped-only. An orphan's owner is missing, so its owner tenant is NULL and the owner term never admits it.

The other entry point, `TenantSafeReportsService`, passes no owner term and stays stamp-only, as before.

### 9.2 Tests

Test 77 plants, in addition to §2's rows:
- `PNULLB`: NULL stamp, agency in tenant B.
- `PNULLNOAG`: NULL stamp, no agency.
- `PCONF`: stamped tenant A, agency in tenant B (a conflict).
- NULL-stamped documents whose owner is a tenant-B employee, a missing owner, and the NULL-stamped employee `PNULL`.
- A tenant-B-stamped document of `PA1` (a conflict).

| Test | Checks |
|---|---|
| `D105-PR02-NULL-STAMPED-ROW-01` | The safe runtime returns `PA1, PA2, PGRANT, PNULL`, equal to legacy (which is checked too) |
| `D105-PR02-NULL-STAMPED-JOINED-ROW-01` | The NULL-stamped document is joined to `PA1`, and the NULL-stamped document of the NULL-stamped `PNULL` to `PNULL`, in both engines |
| `D105-PR02-NEVER-WIDER-01` | In both engines: none of `PB1`, `PCONF`, `PNULLB`, `PNULLNOAG` is returned to tenant A. The `documents` source returns exactly the two tenant-A NULL-stamped documents. The conflicting document is not joined to `PA1` |
| `D105-PR02-BUILDER-NEVER-WIDER-01` | The composer alone, with the owner term and **no** engine terms, run on the database: `PNULL` is returned; `PB1`, `PNULLB`, `PNULLNOAG` are not; `documents` returns exactly the two tenant-A NULL-stamped documents |

`saas:validate` gains six unit checks (`reports-scaffolding`, now 23): the stamp-only term without an owner term; the attributed SQL for the primary and for a join; refusal of an owner term without `= $1`, with `$10`, with `;`, or missing; refusal of a non-`$n` parameter; refusal of attribution on a free-form join.

Run on a fresh fixture (`evidence/report-parity/engine-differential-after-pr02-result.txt`): 8 PASS, 3 OBSERVED (the open PR-03 and PR-06 probes). **Every source total now agrees**: employees 13/13, documents 37/37, the six joined employee sources equal. The PR-03 probe now shows `PNULL` for an A1 user too: it is an A1 employee. The manifest has 900 tests: two probes became tests and two tests were added.

Tests 75 (9/9), 76 (2/2) and 28 (18/18), which exercise the safe SQL and REV-045, pass unchanged.

### 9.3 Negative controls

`evidence/report-parity/pr02-negative-controls-result.txt`:

| Control | Mutation | Result |
|---|---|---|
| NC-88 | The adapter passes no owner term (stamp-only, as before) | CAUGHT by the row and joined-row tests |
| NC-89 | The composer renders joins without attribution | CAUGHT by the joined-row test |
| NC-90 | The where builder ignores the owner term for the primary table | CAUGHT by the row test |
| NC-91 | The owner condition dropped: every NULL-stamped row counts (`<stamp> = $1 OR <stamp> IS NULL`) | CAUGHT by `D105-PR02-BUILDER-NEVER-WIDER-01` (`PNULLB`, `PNULLNOAG` returned) |
| NC-92 | The adapter's primary consistency term dropped | CAUGHT by `D105-PR02-NEVER-WIDER-01` (`PCONF` returned) |

Through the adapter, NC-91 alone changes no result: the consistency term still excludes `PNULLB` and `PNULLNOAG`. That is the second guard. The builder-level test exists so that each guard is checked on its own.

Several controls also fail other tests: each such failure is listed in the evidence file. NC-83 … NC-87 were rerun on the changed test file and are still CAUGHT. The unmutated build is green, and the authoritative build is unchanged.

### 9.4 What remains

- PR-03 (agency restriction) is open, a product decision tied to BD-05. *(Decided and implemented afterwards: §10.)*
- PR-06 … PR-08 are open (low).
- How many NULL-stamped rows production has (§6) still needs a separate authorization.
- **The flag stays off.**

## 10. Implementation of PR-03

The product owner chose option (a), **list parity**, on 2026-12-18 ("Implement PR-03 (a)"). A report on the tenant-safe runtime shows a user exactly the rows of the corresponding list page, as far as the agency restriction goes. Application code only. The legacy engine, the database, stored reports and the flag defaults are unchanged. With the flag off, nothing a user sees changes. PR-06 … PR-08 were not part of this decision.

### 10.1 The rule

The rule applies to the 13 READY sources with an agency column.

| Primary table (sources) | Non-platform user of agency X | List it mirrors |
|---|---|---|
| `employees` (`employees` and the six joined employee sources) | Agency X, plus employees granted to X in `employee_agency_access` with `canView = true` | `employees.service` `listWhere` |
| `applicants` (`applicants` and three joined sources) | Agency X | `applicants.service` `findAll` |
| `agencies` | Agency-bound roles (Agency Manager, Agency User): agency X, or nothing without an agency. Other roles: every agency of the tenant | `agencies.service` `findAll` |
| `vehicles` | No agency restriction | `vehicles.service` `listVehicles` |

These callers get no agency restriction, as in the lists:
- Platform users (`agencyIsSystem === true`, platform authority).
- Users without an agency.

The tenant term (PR-02 included) always applies; the rule decides the agency term only. Sources without an agency column (documents, compliance, finance, attendance, workflows, …) have no agency restriction in either engine, as before.

**Two deliberate differences from the lists, both narrower.**
- On the `agencies` source, a caller **without a role name** is treated as agency-bound: own agency, or nothing. The agencies list would treat it as a tenant-level role. Every real report user has a role, since `reports:read` comes from one. A code path that forgot to pass the role therefore sees less, never more.
- A future source with an agency column whose primary table is not in the table above is restricted to the caller's own agency (fail closed).

### 10.2 Changes

| File | Change |
|---|---|
| `reports/report-agency-scope.ts` (new) | `reportAgencyScope(def, caller)` returns the rule of §10.1 for one source and caller. `isAgencyBoundRole` is the agencies list's role test. |
| `saas/reports/where-builder.ts` | `BuildContext.agencyScope` (`none` / `deny` / `agency`, optionally with `employeeViewGrants`). When set, it replaces `agencyIds`. `deny` adds `FALSE`. `agency` adds `<primary>.<agencyColumn> = $n`. With grants it adds `(<own> OR <primary>.id IN (SELECT "employeeId" FROM "employee_agency_access" WHERE "agencyId" = $n AND "canView" = true))`. The agency id is a parameter and must be a UUID. A scope on a source without an agency column, or grants off the `employees` table, is refused. |
| `reports/reports.service.ts` (`executeReportTenantSafe`) | The context gets `agencyScope = reportAgencyScope(m.def, caller)` instead of `UserContext.agencyIds`. The scope now comes from the authenticated caller, as in the lists, whether or not `MULTI_TENANT_ENABLED` attaches a `UserContext`. Before, a request without one had no agency restriction at all. |
| `reports/report-tenant-scope.ts`, `reports/reports.controller.ts` | `ReportCaller.role` (the role name in the selected tenant, from JwtStrategy). It is passed by the three executing routes: preview, run and export. The legacy engine does not read it. |

`TenantSafeReportsService`, the dormant second entry point, still uses `UserContext.agencyIds` and is unchanged.

### 10.3 Tests

Test 77 plants, in addition to §2 and §9.2:
- A `canView = false` grant of `PA1` to agency A2.
- A `canView` grant of the tenant-B employee `PB1` to agency A2.
- Applicants `QA1` (agency A1) and `QA2` (agency A2).
- A vehicle of agency A1.

The two PR-03 probes became security tests:

| Test | Checks |
|---|---|
| `D105-PR03-AGENCY-SCOPE-01` | The rule, in-process, for each caller kind. Employees: A1 user `PA1, PGRANT, PNULL`; A2 user `PA2, PGRANT` (not `PA1`: no `canView`; not `PB1`: tenant B); platform user and user without an agency see everything legacy does. A joined employee source follows its primary table. Applicants: own agency, unrestricted for the platform user and the user without an agency. Agencies: tenant-wide for HR Manager, Read Only and the platform user; Agency Manager of A2 only A2, without an agency nothing; a caller without a role only its own agency. Vehicles: tenant-wide for an A2 user. |
| `D105-PR03-LIST-PARITY-01` | Over HTTP, for HR Manager (A1), Read Only (A2), Agency Manager (A2) and the platform user: the employees, applicants, agencies and vehicles list endpoints against the safe report for the same user. Both sides are limited to the rows of tenant A the legacy report returns, because tenant attribution is PR-02's subject. **12 pairs compared, all equal.** Skipped: three pairs where the list answers 403 for that user, and the platform user's vehicles, whose list follows the selected tenant (the fixture platform user has no tenant-A membership). Each skip is named in the test's note. |

`saas:validate` has five new unit checks of the agency term (`reports-scaffolding`, now 28).

Run on a fresh fixture (`evidence/report-parity/engine-differential-after-pr03-result.txt`): 10 PASS, 1 OBSERVED (the open PR-06 probe). The manifest stays at 900 tests: two probes became tests. Tests 75 (9/9), 76 (2/2) and 28 (18/18) pass unchanged.

### 10.4 Negative controls

`evidence/report-parity/pr03-negative-controls-result.txt`:

| Control | Mutation | Expected catcher |
|---|---|---|
| NC-93 | No agency scope at all (every report tenant-wide, as legacy) | Rule and list-parity tests |
| NC-94 | Employee view grants ignored (own agency only, the safe runtime before) | Rule and list-parity tests |
| NC-95 | `canView` not checked | Rule test |
| NC-96 | Agency-bound roles treated as tenant-level on `agencies` | Rule test |
| NC-97 | Vehicles restricted to the own agency (before) | Rule and list-parity tests |
| NC-98 | Platform authority ignored | Rule and list-parity tests |
| NC-99 | Agency-bound role without an agency gets no restriction | Rule test |
| NC-100 | A caller without a role treated as tenant-level | Rule test |

All eight are CAUGHT by their expected tests. The HTTP list-parity test also catches NC-95 (agency A2's employees report then includes `PA1`) and NC-96 (Agency Manager's agencies report then lists every agency). NC-83 … NC-92 were rerun on the changed test file and are still CAUGHT. The unmutated build is green, and the authoritative build is unchanged.

### 10.5 What remains

- PR-06 … PR-08 were open (low) at this point; they were decided next (§11).
- The production counts of §6 (NULL-stamped rows; users with an agency and `reports:read`, by role) still need a separate authorization.
- **The flag stays off.** Enabling it is a separate decision. All three findings that change which rows a user sees (PR-01 … PR-03) are now decided and implemented.


## 11. Implementation of PR-06 and PR-07; PR-08 recorded

The product owner decided on 2026-12-18:
- "Approve PR-06 option (a)": change the response column metadata only. Internal UUID handling, decimal precision, financial calculations and the original values stay exactly as they are.
- "Approve PR-07 option (a)": explicit, user-defined sorting is kept, and the fallback order matches the legacy engine.
- "PR-08: Record only, no implementation."

Application code only, in the tenant-safe runtime. The legacy engine, the database, the schema, migrations and stored reports are unchanged. `TENANT_SAFE_REPORTS_ENABLED` stays off, so nothing a user sees changes.

### 11.1 Changes

| Area | File | Change |
|---|---|---|
| PR-06 | `backend/src/reports/report-column-type.ts` (new) | `responseColumnType(safeType, legacyType)`: the legacy registry's type for the column; without one, `uuid` → `string` and `decimal` → `number`; any other type unchanged. |
| PR-06 | `backend/src/reports/reports.service.ts` (safe adapter only) | `columns[].type` in the response comes from `responseColumnType`. The rows are returned exactly as before. |
| PR-07 | `backend/src/saas/reports/runtime/report-sources.ts` | The `employees_documents` source no longer declares `defaultSort`. A report without sort keys falls back to the composer's existing legacy order, `<primary>."createdAt" DESC` and then the row key (doc 104 RP-D5). A report's own sort keys are applied as before. |

What PR-06 does **not** change:
- The safe registry still declares the 25 `uuid` and `decimal` fields. The filter validation, the SQL, parameter casting and row values use the registry as before.
- No value is converted. An amount stays the driver's decimal object (`Decimal2`) with its stored precision, and an id stays the stored UUID string.
- No financial calculation is touched.
- The exporters and the screen read `columns[].type` only for dates (§4 PR-06), so the files they produce are the same (§11.2).

The registry diff after the change (`evidence/report-parity/registry-diff-after-pr06-pr07-result.txt`):
- The safe-only `defaultSort` restriction is gone (`restrictions (0)`).
- The 25 internal type differences remain on purpose. The response now carries the legacy types.
- The PR-08 differences remain: `defaults (2)` and `hideDiff (1)`.

### 11.2 Tests

In test 77, the last decision probe (`D105-PARITY-EMPTY-COLUMNS`) became a security test, and three tests were added:

| Test | What it checks |
|---|---|
| `D105-PR06-COLUMN-TYPES-01` | For every READY source, with all fields and with no stored columns (48 runs), the legacy and safe engines return the same keys and types, and the safe response never contains `uuid` or `decimal`. The safe registry still declares the 25 internal `uuid`/`decimal` fields. |
| `D105-PR06-DECIMAL-PRECISION-01` | Two finance records of tenant A: 99999999.99 (the largest DECIMAL(10,2)), 0.01, 12345678.91, 0.10, 0.20 and NULL. The safe values equal the stored values exactly (compared in whole cents, never as floating point) and have the same JavaScript representation as in the legacy engine (the driver's decimal class, `Decimal2`, in both). Ids are the stored UUID strings. The sum of the returned amounts equals the database sum. |
| `D105-PR06-EXPORT-COMPAT-01` | The real export path (`export()`: the engine with the format's row cap, then the exporter) for a finance report with ids and amounts. **The Excel, PDF and Word files of both engines are byte-for-byte identical** at the same instant (the clock is fixed inside the test). The Excel cells contain the exact amounts. Loading the stored report and the access checks are stubbed: they have their own tests. |
| `D105-PR07-DEFAULT-ORDER-01` | `employees_documents`, four shapes: no sort keys; `docName ASC`; `empFirstName DESC`; `empFirstName ASC, docName DESC`. Both engines return the same row order. The explicit DESC sort is applied. Without sort keys, the employees appear in `createdAt DESC` order. |

`saas:validate` has three new checks (`reports-scaffolding`, now 31).

Run on a fresh fixture (`evidence/report-parity/engine-differential-after-pr06-pr07-result.txt`): **14 PASS, 0 OBSERVED**. The manifest has 903 tests: one probe became a test and three tests were added.

Regression tests run separately on a fresh fixture: report paging and safe-runtime paging (tests 74 and 75), the report snapshot (76), historical orphans (73), isolation hardening (28), bulk finance (52) and finance authorization (60). All their tests passed, 0 FAIL.

### 11.3 Negative controls

`evidence/report-parity/pr06-pr07-negative-controls-result.txt`:

| Control | Mutation | Expected catcher |
|---|---|---|
| NC-101 | The adapter returns the internal type (`uuid`, `decimal`) | Column types test |
| NC-102 | `responseColumnType` returns the internal type unchanged | Column types test |
| NC-103 | Every `Decimal` row value converted to a JavaScript number | Precision and export tests |
| NC-104 | The removed default sort `empLastName ASC` restored | Default order test |
| NC-105 | The composer ignores a report's sort keys | Default order test |

All five are CAUGHT by their expected tests, and NC-83 … NC-100 were rerun on the changed test file and are still CAUGHT. The unmutated build is green (14 PASS), and the authoritative build is unchanged.

NC-103 needed a correction. Its first version picked decimal values by the class name `Decimal`. The driver's class is named `Decimal2`, which the precision test now records. So the first version changed nothing and was reported NOT CAUGHT: an equivalent mutant, not a gap in the tests. With the selector "an object with `toFixed`", the conversion happens, and both the precision test and the export test catch it. Both runs are in the evidence file.

### 11.4 PR-08, recorded only

No implementation. The safe registry's `defaultColumns` for `agencies` and `compliance_alerts`, and `hideByDefault` of `compliance_alerts.id`, still differ from the legacy registry. The report builder reads the legacy registry (`getDataSources`), so users see no difference. **Condition:** before the builder is ever switched to the safe registry, this metadata must be aligned or the switch re-reviewed. The registry diff (`defaults (2)`, `hideDiff (1)`) shows the difference.

### 11.5 Observation outside these decisions (not changed)

The export test shows how amounts appear in an export today, **in both engines**. The exporter's `formatValue` writes a `Decimal` as its JSON text. So an Excel, PDF or Word cell holds `"0.1"`, with the quotes, for a stored 0.10: the trailing zero is dropped and the value is text, not a number. The screen shows `0.1`. The legacy engine, which users run today, behaves the same way. It was not changed, because it is outside the approved scope. If it should change, that needs its own decision.

### 11.6 What remains

- Every parity finding (PR-01 … PR-08) is now decided. PR-08 is recorded with the condition in §11.4.
- The production counts of §6 still need a separate authorization.
- **The flag stays off.** Enabling it is a separate decision.
- The export formatting of amounts (§11.5) is a separate question if wanted.
