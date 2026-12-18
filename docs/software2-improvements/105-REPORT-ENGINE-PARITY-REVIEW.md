# 105 — Report engine parity review: tenant-safe runtime vs legacy engine

| | |
|---|---|
| Status | Review for product-owner decision. **PR-01, PR-04 and PR-05 approved 2026-12-17 ("Fix PR-01 PR-04 PR-05", option (a) each) and implemented (§8). PR-02 approved 2026-12-18 ("Fix PR-02 only", option (a)) and implemented (§9). PR-03 approved 2026-12-18 ("Implement PR-03 (a)", list parity) and implemented (§10). PR-06 (a) and PR-07 (a) approved 2026-12-18 and implemented; PR-08 recorded only (§11). Financial amount export formatting (Phase 1), an independent improvement of both engines' exports, approved 2026-12-18 and implemented (§12).** Every finding is now decided. The flag `TENANT_SAFE_REPORTS_ENABLED` stays off. |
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

The export test shows how amounts appear in an export today, **in both engines**. The exporter's `formatValue` writes a `Decimal` as its JSON text. So an Excel, PDF or Word cell holds `"0.1"`, with the quotes, for a stored 0.10: the trailing zero is dropped and the value is text, not a number. The screen shows `0.1`. The legacy engine, which users run today, behaves the same way. It was not changed, because it is outside the approved scope. If it should change, that needs its own decision. **Update:** approved separately ("I approve Phase 1 ONLY — Financial Amount Export Formatting Fix", 2026-12-18) and implemented in §12.

### 11.6 What remains

- Every parity finding (PR-01 … PR-08) is now decided. PR-08 is recorded with the condition in §11.4.
- The production counts of §6 still need a separate authorization.
- **The flag stays off.** Enabling it is a separate decision.
- The export formatting of amounts (§11.5) was approved separately and implemented as an independent improvement (§12).

## 12. Financial amount export formatting (Phase 1) — an independent improvement

**Authorized** 2026-12-18: "I approve Phase 1 ONLY — Financial Amount Export Formatting Fix" (reviewed commit `4ce8140`, reference §11.5). It is not a parity finding: it corrects how **both** engines write amounts into Excel, PDF and Word exports. It touches only the export layer. Report execution, SQL, authorization, financial calculations, stored values and stored reports are unchanged. The database, `schema.prisma` and migrations are untouched (DB-01 … DB-07). `TENANT_SAFE_REPORTS_ENABLED` stays off.

### 12.1 Root cause

`ReportsService.formatValue()` (the cell formatter of `toExcel`, `toPdf` and `toWord`) handled `null`, dates and date strings. It sent **every other object** through `JSON.stringify`. The database driver returns a `DECIMAL` column as a Prisma `Decimal` object (class name `Decimal2`). `JSON.stringify` writes it as its shortest decimal string **with JSON quotes**. So a stored 0.10 reached every export as the text `"0.1"`:
- the quote characters were part of the cell;
- trailing zeros were lost;
- an Excel cell was text, so SUM gave 0 and AVERAGE `#DIV/0!` (§12.6).

Both engines export through the same `ReportsService.export()`, so the legacy engine, which users run today, had the defect too.

### 12.2 Implementation

| File | Change |
|---|---|
| `backend/src/reports/report-money-format.ts` (new) | The central mechanism. It holds four parts: `MONETARY_REPORT_COLUMNS`, the inventory of money columns per report source (§12.3); `moneyColumnOf(dataSource, key, storedColumns)`, which classifies one export column; `formatMoneyCell(value, spec)`, which formats one value (§12.4); and `fitFontSize`, which fits an amount into a Word cell. |
| `backend/src/reports/reports.service.ts` (exporters only) | `toExcel`, `toPdf` and `toWord` ask `moneySpecs(report, columns)` which columns are money. Money cells use the formatter. **Every other cell still goes through `formatValue`, unchanged.** Two helpers were added: `pdfMoneyText` (right-aligned, shrink-to-fit) and `WORD_TEXT_WIDTH_TWIPS`. |
| `backend/src/saas/__validation__/reports.check.ts` | 10 new checks (`reports-scaffolding`, now 41): the formatter on every approved value, the precision boundary and fallback, Float storage, exact totals, `fitFontSize`, the classification, and the inventory against both registries and `schema.prisma` (read-only). |
| `backend/test/security/tests/78-financial-export-format.test.mjs` (new) | 10 security tests (§12.7). |
| `backend/test/security/tests/77-doc105-engine-parity.test.mjs` | `D105-PR06-EXPORT-COMPAT-01` now asserts the new formatting: numeric cells, `0.00`, NULL blank, text ids, no quotes. The byte-for-byte parity of the two engines' files is kept. |
| `backend/test/security/negative-controls.mjs`, `manifest.mjs` | NC-106 … NC-120. The manifest is regenerated (913 tests). |

Principles:
- **Classification from trusted metadata only.** A column is money when the report's `dataSource` and the column key are in the inventory. The value is never used to guess: a number is not money because it is a number. The inventory reads the report, not the engine's result, so both engines classify identically.
- **Aggregates.** SUM, AVG, MIN and MAX of an amount are amounts. **COUNT of an amount column is a counter** and is not money-formatted.
- **Decimal identification** uses Prisma's supported `Prisma.Decimal.isDecimal`, never the class name.
- **The value stays exact up to the last step.** The display text is `Decimal.toFixed(scale)`. Here `scale` = max(column scale, the value's own decimal places), so it only adds zeros and never rounds. No floating-point arithmetic is done on an amount.
- **PR-06 is untouched.** The run/preview responses, `columns[].type` and the row values are unchanged. Only the files differ.

### 12.3 Monetary-field inventory

Built from both source registries and `schema.prisma`. `saas:validate` checks it against both, and test 78 checks it against real exports.

| Source | Column | Stored as | Scale shown |
|---|---|---|---|
| `finance` | `companyDisbursedAmount` | `FinancialRecord` `Decimal(10,2)` NOT NULL default 0 | 2 |
| `finance` | `employeeOrAgencyPaidAmount` | `Decimal(10,2)` NOT NULL default 0 | 2 |
| `finance` | `deductionAmount` | `Decimal(10,2)` nullable | 2 |
| `job_ads` | `salaryMin`, `salaryMax` | `JobAd` `Decimal(10,2)` nullable | 2 |
| `maintenance_records` | `cost`, `laborCost`, `partsCost` | `MaintenanceRecord` `Float` (double precision, no declared scale), nullable | 2, or every stored decimal if there are more |

Money exists in other models, but **no report source exposes it**, so it is not in the inventory:
- `salaryAgreed`, `amountPerEmployee` and `amount`: `Decimal(10,2)`;
- `totalAmount`: `Decimal(14,2)`;
- `purchaseCost`, `unitCost` and `totalCost`: `Float`.

**Not money**, and unchanged:
- counters and measures: `yearsExperience`, `fileSize`, renewal days, `year`, mileage fields, `workingHours`;
- every identifier, UUID, phone number, national id, document or reference number, and postal code;
- dates, booleans, text, JSON.

No money column has a declared scale above 2. If one is ever added with a larger scale, the formatter shows all its decimals: §12.4 never rounds.

### 12.4 Precision and the fallback

`formatMoneyCell` returns one of four results:

| Result | When | Excel | PDF / Word |
|---|---|---|---|
| `blank` | NULL | empty cell (`null`), **never 0** | empty |
| `number` | The exact text has at most **15 significant digits** (what a double reproduces for every decimal) **and** the number formats back to the same text | native number; `numFmt` `0.00` (or `0.000…` when the value has more decimals) | the exact text |
| `text` (`precision`) | Otherwise, e.g. an AVG `8024808.282142857143` (19 digits) | **the exact decimal as text**, right-aligned, no quotes | the exact text |
| `other` | not a number (unexpected type) | the former `formatValue` | the former `formatValue` |

Details:
- Negative zero becomes `0.00`.
- A `Float` value converts through its shortest round-trip decimal string, e.g. `0.30000000000000004`. That is exactly the stored double, so it is kept as such, never rounded to `0.30`.
- `numFmt` `0.00` matches the approved display: no thousands separator and no currency symbol. The record's `currency` column is unchanged.
- No formula is ever written: cells get a plain value.

**The fallback.** A stored `Decimal(10,2)` value has at most 10 significant digits, so a single amount is always a number. The fallback applies only to an aggregate that a double cannot hold exactly: a long AVG, or a SUM with more than 15 digits.
- The cell then holds the exact decimal as text. Excel cannot compute with it, but nothing is silently rounded.
- This is the documented limitation (§12.10).

### 12.5 Before and after

From the synthetic sample (`evidence/financial-export/`, §12.8):

| Stored value | Before (all three formats) | After: Excel cell | After: PDF / Word |
|---|---|---|---|
| 0.10 | `"0.1"` (text) | number 0.1, shown `0.10` | `0.10` |
| 0.20 | `"0.2"` | number, `0.20` | `0.20` |
| 1250.50 | `"1250.5"` | number, `1250.50` | `1250.50` |
| 1500.00 | `"1500"` | number, `1500.00` | `1500.00` |
| 12345678.91 | `"12345678.91"` | number, `12345678.91` | `12345678.91` |
| 0 / 0.00 | `"0"` | number, `0.00` | `0.00` |
| -0.01 / -1250.50 | `"-0.01"` / `"-1250.5"` | number, `-0.01` / `-1250.50` | `-0.01` / `-1250.50` |
| NULL | empty string | empty cell | empty |
| AVG 8024808.282142857143 | `"8024808.282142857143"` | text `8024808.282142857143` (fallback) | `8024808.282142857143` |

Layout:
- **Excel:** amounts are right-aligned, and the column is widened to fit the longest amount.
- **PDF:** amounts are right-aligned to the cell edge. One wider than its cell is drawn in a smaller font (down to 3.5 pt); one still wider wraps inside the cell. It is never cut off with an ellipsis.
- **Word:** amounts are right-aligned. One wider than its share of the page gets a smaller font (down to 6 pt), so `99999999.99` no longer breaks across two lines.

Unchanged:
- **Other cells**, the page layouts, the header, the truncation notice and the orphan totals.
- **Languages.** The amounts are locale-independent, like the dates (`formatDisplayDate`). The localized labels are unchanged.

### 12.6 Excel numeric verification

- **Test 78** reopens every Excel export with ExcelJS. Each amount cell is checked for:
  - type `Number` and `numFmt` `0.00`;
  - a value equal to the stored decimal (`Prisma.Decimal` equality) and the sign kept;
  - NULL as an empty `Null` cell.

  The checks also cover the rest of the sheet and the totals:
  - payroll references with leading zeros (`0007801`) and UUIDs stay `String`;
  - dates are the former text;
  - no cell contains a quote;
  - the sum of the numeric cells equals the stored database sum.
- **A spreadsheet application agrees** (`evidence/financial-export/spreadsheet-recalc-result.txt`). LibreOffice Calc recalculated SUM, AVERAGE, COUNT and MIN over the amount columns of the sample:

  | | Before | After |
  |---|---|---|
  | SUM | 0 | 112345791.05 (exact) |
  | AVERAGE | `#DIV/0!` | computed |
  | COUNT | 0 | 14 (10 for the deductions: NULLs are empty cells, not zeros) |

  Sorting and filtering are numeric for the same reason: the cells are numbers.

### 12.7 Tests

Test 78 (`78-financial-export-format.test.mjs`). The fixture is 14 tenant-A finance records carrying every approved value, plus one tenant-B record with the same marker; three job ads; and three maintenance records with Float costs.

| Test | What it checks |
|---|---|
| `FINEXP-EXCEL-NUMERIC-01` | Excel, both engines: numeric cells, `0.00`, exact values and signs, NULL blank, text identifiers, dates and currency unchanged, no quotes, exact totals, no tenant-B row. |
| `FINEXP-PRECISION-FALLBACK-01` | Grouped report: SUM is an exact number. AVG (19 digits) is the exact text in Excel, PDF and Word. COUNT is a counter. A PDF amount too wide for its column is shrunk (6.2 pt) or wrapped, never cut. |
| `FINEXP-PDF-CONTENT-01` | PDF, both engines: the text items of the content streams, mapped to rows (serial number) and columns (header positions). Each row has its reference and the exact amounts (trailing zeros, signs, NULL empty, no quotes). Each amount's right edge is the cell edge (±0.05 pt) and nothing overflows. |
| `FINEXP-WORD-CONTENT-01` | Word, both engines: the `document.xml` table. Header, one row per record, exact amount texts, right-aligned paragraphs, a font size that keeps each amount on one line, identifiers and dates unchanged. |
| `FINEXP-ENGINE-PARITY-01` | Finance, job ads and maintenance: the Excel, PDF and Word files of both engines are byte-for-byte identical. |
| `FINEXP-OTHER-SOURCES-01` | Job-ad salaries and maintenance costs: exact values, `0.00`/`0.000`, the Float fallback `0.30000000000000004`, NULL blank, mileage not money. |
| `FINEXP-NON-MONEY-UNCHANGED-01` | All 24 READY sources with every column: 3,847 non-money cells equal the former `formatValue` output, text stays text, and no cell gets the money format. |
| `FINEXP-STORED-VALUES-01` | Nine exports (both engines, plain and grouped) leave every financial record's amounts and `updatedAt` unchanged. The stored amounts must also still equal, exactly, the values the fixture inserted, so a write by an earlier export in the file is caught too. |
| `FINEXP-HTTP-EXPORT-01` | `POST /reports/:id/export` of a stored report (the application endpoint): correct Excel cells; PDF and Word served; the stored report definition and the records unchanged, and the amounts as inserted; a recruiter and a tenant-B user get no file (403/404). |
| `FINEXP-SOURCE-VISIBILITY-01` | Both engines, three formats: a tenant-A user without `finance:read` gets `REPORT.SOURCE_FORBIDDEN` and no file; a finance user gets the file. |

Results (fresh synthetic fixture): tests 77 and 78, 24/24 PASS. Regression run of the report, finance, tenant-isolation and authorization files (28, 52, 60, 73, 74, 75, 76, 77, 78): 104/104 PASS. `saas:validate`: all suites pass (`reports-scaffolding` 41). Evidence: `evidence/financial-export/financial-export-tests-result.txt`.

### 12.8 Evidence and sample files

`evidence/financial-export/` (synthetic data only, no customer or production data):
- `before/` and `after/Financial-Report-Sample.{xlsx,pdf,docx}`. They are generated by `make-financial-samples.cjs` through the real exporters, with a fixed clock: `before/` at `4ce8140`, `after/` with this change.
- `screenshots/`: renders of the PDF, of the Excel amount columns and of the Word table, before and after. LibreOffice and pdftoppm were used for the renders only.
- `spreadsheet-recalc-result.txt` (§12.6) and `sample-pdf-text-before-after.txt`.
- `financial-export-tests-result.txt` and `financial-export-negative-controls-result.txt`.

### 12.9 Negative controls

Each control puts back one incorrect behaviour and must be caught by a test that reads the produced file.

| Control | Required item | Mutation | Expected catcher |
|---|---|---|---|
| NC-106 | 1 | No money columns: every Decimal through `JSON.stringify` (the old behaviour) | Excel, PDF, Word tests; test 77 export test |
| NC-107 | 2 | Excel amount written as text | Excel test, HTTP test |
| NC-108 | 3 | The 15-digit and round-trip guards removed (precision lost in Excel) | Fallback test, other sources |
| NC-109 | 3 | The amount rounded to two decimals | Fallback test, other sources |
| NC-110 | 4 | PDF/Word print the JS number (`0.1`, `1500`) | PDF test, Word test |
| NC-111 | 5 | NULL formatted as 0 | Excel, PDF, Word tests |
| NC-112 | 6 | Absolute value exported | Excel, PDF, Word tests |
| NC-113 | 7 | Digit-only text written as a number | Excel test, non-money test |
| NC-114 | 8 | Money formatting only when the safe runtime is off | Engine parity test, Excel test, test 77 export test |
| NC-115 | 9 | The export truncates stored amounts | Stored values test, HTTP test |
| NC-116 | 10 | The export no longer checks the source permission | Visibility test |
| NC-117 | — | COUNT of an amount formatted as money | Fallback test |
| NC-118 | — | PDF amounts left-aligned with an ellipsis | PDF test, fallback test |
| NC-119 | — | Word right alignment removed | Word test |
| NC-120 | — | Word amounts keep the base font size | Word test |

Results: **15/15 CAUGHT**, each by the expected test that reads the produced file. The unmutated build is green (24 PASS), and the authoritative `dist` is unchanged.

The first run (NC-83 … NC-120) caught every control except NC-115. Only `FINEXP-EXCEL-NUMERIC-01` failed (the exported total no longer matched the stored total). The stored-value tests missed the write because the first export of the file had already truncated the values, so their before/after snapshots were equal. Those two tests now also compare every stored amount exactly with the value the fixture inserted. No assertion was removed. The rerun (NC-106 … NC-120) caught all 15. NC-83 … NC-105 (earlier phases) were caught in the first run. Evidence: `evidence/financial-export/financial-export-negative-controls-result.txt`.

### 12.10 Remaining limitations

- **The precision fallback** (§12.4). An aggregate with more than 15 significant digits, such as a long AVG, is exact text in Excel. Excel cannot compute with it until the user converts it. Rounding it to a number would hide digits, which the approval forbids.
- **Float maintenance costs.** These are stored as doubles. A value that was entered as 0.30 but stored as 0.30000000000000004 is shown with every digit of the stored value. The export never fixes stored data (DB-02).
- **Display format.** `0.00` has no thousands separator and no currency symbol, matching the approved display. A localized number format (e.g. a decimal comma) would need its own decision. Dates are locale-independent in the same way.
- **The PDF and its fonts.** The PDF uses the existing built-in Helvetica, which has no RTL shaping or Arabic glyphs. This is unchanged; RTL text in PDF exports was outside this phase.
- **Word cell widths.** Word assumes equal column widths on the default A4 portrait page. A reader that widens columns shows the amount at the same, possibly smaller, size.
- **Run and preview responses** keep returning the driver's decimal objects (PR-06). Only the export files change.

### 12.11 Status

**Phase 1: COMPLETED, VERIFIED AND APPROVED.** The Product Owner gave final acceptance on 2026-12-18 ("Approve Phase 1"; "formally record my final acceptance of Phase 1 as delivered at commit f132e0e"). The accepted delivery is commit `f132e0e08e3fef674bc58378794f1d011d2a3d71`. CI succeeded on it: push run 50331531090 and pull_request run 50331545240. The acceptance does not authorize Phase 2 or any other work. The Product Owner will conduct the restored-database compatibility review independently. PR #1 stays open, draft and unmerged, and `TENANT_SAFE_REPORTS_ENABLED` stays off.

- **Implemented and verified locally:** tests 77/78 24/24; regression of files 28, 52, 60 and 73–78 104/104; NC-106 … NC-120 15/15 CAUGHT; `saas:validate` all suites pass.
- Local release gate (all 16 steps passed): tsc and build (backend and frontend); static checks 28/28, including API-error localization 183/183; mutation-body guard OK; self-tests; Profile A 900 executed (897 PASS, 3 OBSERVED, 0 FAIL); Profile B 98/98; legacy harnesses; migrations; browser in 7 phases with 0 failures; backup/restore; private storage; dependency audit OK (25 of 25 documented residuals still reported, no undocumented advisory). Manifest: 913 tests.
- **CI:** the GitHub Actions push and pull_request runs on the commit are reported in the PR #1 description.
- **Unchanged:** no database, schema, `schema.prisma`, migration, stored financial value or stored report definition was changed, and nothing connected to production. `TENANT_SAFE_REPORTS_ENABLED` stays off. Run and preview responses, the PR-06 response metadata, SQL, authorization, sorting, paging, filters, truncation notices and row counts are unchanged.
- **Not started (needs separate approval):** Phase 2, the restored-database compatibility review, the production counts, PR-08, enabling the flag.
