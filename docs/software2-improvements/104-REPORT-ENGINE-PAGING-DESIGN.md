# 104 — Report-engine paging: design proposal

| | |
|---|---|
| Status | Design for product-owner review. **Step 1 (RP-D1, RP-D2) and step 2 (RP-D3) approved 2026-12-17 and implemented (§12, §13). Step 3 (RP-D4) approved the same day: the truncation marker is implemented (§14); the export cap stayed unchanged because option (b) failed its measurement (§14.1). RP-D4b (the cap per format) decided the same day: Excel and PDF 10,000 rows, Word 1,000, implemented (§15). Step 4 (RP-D5, RP-D6 (a), RP-D7 (a), the safe runtime) approved the same day and implemented (§16). Step 4 found RP-8: the safe runtime could not read a stored report filter (§16.5). RP-D9 (a), the fix, was approved the same day and is implemented (§17). RP-D8 (count and rows in one snapshot) was approved the same day and is implemented (§18).** Every decision in §10 is now decided. The safe runtime's flag stays off until a parity review of both engines (§17.5). No step changes a schema, migration or index. |
| Requested | "Draft pager design", 2026-12-17, after `3a01a22` left the three report-engine pagers unchanged (`103` §18, `100` §18 item 9). |
| Code reviewed at | `3a01a22` |
| Database policy | Every proposal is a change to the SQL the application sends: ORDER BY, the count query and request validation. Nothing touches a database object or a stored report definition (DB-01 … DB-07, §7). |
| Evidence | `evidence/report-paging/`: the SQL reproduction run on PostgreSQL 16.15 and 18.3 (identical results), and a probe of the safe runtime's generated SQL. Synthetic data only, on throwaway local clusters that were removed after the run. |

## 1. Summary

The report engines page with `LIMIT … OFFSET …`. They share the list queries' defect: the sort has no unique last key. They also have defects of their own, and some are larger than the paging one:

| Id | Finding | Engine | Who sees it |
|---|---|---|---|
| RP-1 | Sort is not a total order. Reading pages one after another returns a row twice and misses another. The default sort repeated a row in **888 of 2,418** tested combinations. | legacy | API paging; which rows appear on the first page; which rows make it into a truncated export |
| RP-2 | The 8 one-to-many joined sources report `total` = number of distinct primary rows, but return one row per joined pair. A client that pages up to `total` never sees the rest: **9 of 12** rows in the reproduction, with 3 rows never shown. | legacy | Run ("100 of 40 rows"), API paging |
| RP-3 | Grouped and aggregate-only reports fail with a database error (SQLSTATE 42803) unless the report also sorts on a grouped column. Sorting on an aggregated column always fails. A grouped report's `total` is the number of rows on the page. | legacy | Anyone who ticks "Group" or "Aggregate" in the builder |
| RP-4 | Export asks for 50,000 rows, but the legacy engine clamps every request to 1,000 (the safe runtime to 10,000). The file does not say it was cut off. Because of RP-1, which 1,000 rows are exported can change from one export to the next. | both | Every export of a report with more than 1,000 rows |
| RP-5 | The safe runtime emits **no ORDER BY** for 23 of its 24 enabled sources and ignores the report's saved sort. Pages then follow the table's physical row order, which changes when an unrelated column is edited: **8 of 9** rows reached, one repeated. | safe runtime | Only when `TENANT_SAFE_REPORTS_ENABLED=true` (default `false`) |
| RP-6 | The safe runtime ignores grouping and aggregation and silently returns ungrouped rows. | safe runtime | Same flag |
| RP-7 | `TenantSafeReportsService.runReport` builds the same SQL shape again, without a tie-breaker. It is not wired into any module. | unwired | Nobody today |

**Recommendation:** make every report query's order total, using a row key built from the primary keys the engine already joins. Make `total` count what the data query returns. Validate grouped reports before they reach the database. Mark truncated exports. Bring the safe runtime to the same rules before its flag is ever enabled. All of this is query and validation work: no database change, no rewrite of stored reports. Keyset (cursor) paging is not proposed (§5.9).

## 2. Scope and how the pagers are used today

| Pager | File | Reached by |
|---|---|---|
| Legacy engine `executeReport` | `backend/src/reports/reports.service.ts:1381-1564` | Run, preview and export of every saved report, unless the safe route is on (next row) |
| Safe runtime `composeReportSql` | `backend/src/saas/reports/runtime/compose-sql.ts:47-117`, called from `reports.service.ts:1275-1379` | Only when `TENANT_SAFE_REPORTS_ENABLED=true` and the source is `READY` (`reports.service.ts:833-842`). The flag defaults to `false` (`saas/feature-flags/flags.ts:60`). The production value is not in the repository: **UNVERIFIED**. |
| `TenantSafeReportsService.runReport` | `backend/src/saas/reports/runtime/tenant-safe-reports.service.ts:132-206` | Nothing. `executeViaAdapter` throws "not wired" (`:213-224`). |

Callers:

| Call | Page and limit requested | Effective limit |
|---|---|---|
| UI "Run" (`src/app/pages/reports/ReportsDashboard.tsx:289`) | page 1, 100 | 100 |
| UI "Preview" (`reports.service.ts:1253`) | page 1, 50 | 50 |
| Export Excel / PDF / Word (`reports.service.ts:1577`) | page 1, 50,000 | **1,000** in the legacy engine (`clampRunLimit`, `:1401`, `REPORTS_RUN_MAX_LIMIT` `:38`). **10,000** in the safe runtime (`compose-sql.ts:45,104`). |
| API `POST /reports/:id/run` | any page ≥ 1, limit ≥ 1 | `min(limit, 1000)` |

The UI never asks for page 2. Paging past page 1 happens only through the API. In the UI the defects show up differently: rows among ties change between runs (RP-1), the row count is wrong (RP-2), grouped reports fail (RP-3), and exports are silently cut off (RP-4).

## 3. Findings and evidence

Reproduction: `evidence/report-paging/report-pagers-repro.sql`. Results: `report-pagers-repro-result.txt`. Each query in the script is the SQL shape the engine emits today, followed by the proposed shape. PostgreSQL 16.15 and 18.3 gave identical output.

### RP-1 Legacy engine: the order is not total

`reports.service.ts:1498-1507` sorts by the report's sort columns, or by `"<primary>"."createdAt" DESC` when the report has none. Neither is unique. Rows created in the same millisecond tie on `createdAt`, and any user sort column (status, last name, a date) has many ties.

- R1 (9 rows, 6 tied): the tied rows come back as `e3,e4,e5,e7,e8,e6`, an arbitrary order that is not repeatable. With `id` added they come back as `e8,e7,e6,e5,e4,e3`.
- R1b, a sweep over 5 to 30 rows, 3 to n tied, page sizes 1 to 6: the default order returned some row twice (and missed another) in **888 of 2,418** combinations. With `createdAt DESC, id DESC` it did so in **0 of 2,418**.

This is the same mechanism as `AGG-PAGINATION-01`: PostgreSQL's top-N sort orders tied rows differently for different `LIMIT + OFFSET` values.

### RP-2 Legacy engine: `total` and rows disagree for one-to-many sources

For joined sources the count is `COUNT(DISTINCT <primary>."id")` (`:1511-1514`), but the data query returns one row per primary and joined pair. A primary row with no match still appears once, with NULLs.

| Source | Join | Count matches rows? |
|---|---|---|
| `employees_documents`, `employees_work_permits`, `employees_compliance`, `employees_visas`, `applicants_documents`, `applicants_compliance`, `applicants_visas`, `employees_documents_type` | one-to-many | **No.** `total` ≤ rows. |
| `employees_agencies`, `documents_with_type` | many-to-one | Yes |
| 15 single-table sources | none | Yes |

R2 (9 employees, 7 documents spread over 4 of them): `total` = 9, but the data query returns 12 rows. Paging by `total` with page size 3 returns 9 rows: `e3/d1`, `e7` and `e9` are never shown, and `e3`'s documents are split across pages. The proposed shape (§5.3) returns all 12 rows exactly once.

The safe runtime counts with `count(*)` (`compose-sql.ts:108`), which does match its rows. The two engines therefore report different totals for the same report.

### RP-3 Legacy engine: grouped and aggregated reports

The builder offers "Group" and "Aggregate" for every column (`ReportsDashboard.tsx:539,543`). The engine then:

| Report | SQL today | Result (R3) |
|---|---|---|
| Grouped, no sort | `GROUP BY e.status … ORDER BY e."createdAt" DESC` | **ERROR 42803** "column e.createdAt must appear in the GROUP BY clause…" |
| Aggregate only (e.g. COUNT), no sort | `SELECT COUNT(e.id) … ORDER BY e."createdAt" DESC` | **ERROR 42803** |
| Grouped, sorted on the aggregated column | `… ORDER BY e."id" ASC` (the raw column, not the aggregate) | **ERROR 42803** |
| Grouped, sorted on a grouped column | `… ORDER BY e.status` | Works |

Grouped reports also return `total` = number of rows on the page (`:1521,1559`). With limit 1 the API reports total 1 although 3 groups exist. A selected column that is neither grouped nor aggregated also fails with 42803, unless the primary key is among the grouped columns; this is the same validation gap.

The error is not mapped to a client error. The global filter (`common/i18n/i18n-exception.filter.ts`) maps only Prisma P2002, P2025 and foreign-key errors. Any other database error becomes HTTP 500. I did not drive this through the HTTP API in this pass: it is a reading of the code plus the SQL result. No existing test or harness runs a grouped or aggregated report: a search of `backend/test` and `backend/scripts` found none.

### RP-4 Exports are silently truncated

`export()` calls `executeReport(report, { page: 1, limit: 50000 })` (`:1577`). The legacy engine clamps every call to 1,000 (`:1401`). The comment there says this is deliberate defence in depth for run and preview, but export goes through the same clamp. The safe runtime clamps to 10,000. Neither the Excel, PDF nor Word file says rows were left out. Because of RP-1, the rows that make the cut at the 1,000th position can differ between two exports of the same data.

### RP-5 Safe runtime: no order, and the saved sort is ignored

`executeReportTenantSafe` calls `composeReportSql` without `sort` (`reports.service.ts:1344-1348`). The composer then falls back to `def.defaultSort`, which only `employees_documents` defines. The probe (`evidence/report-paging/compose-order-probe-result.txt`) calls the composer the way the service does. **23 of the 24 READY sources produce no ORDER BY**; the 24th sorts by `"e"."lastName" ASC`, which is not unique.

Without ORDER BY, PostgreSQL returns rows in whatever order the plan produces; for a sequential scan that is physical order. R4 reads page 1, then makes an ordinary edit to a non-sort column of one row on page 1, then reads pages 2–3. The edit writes a new row version, which moves the row. Result today: `e1` is returned twice and `e4` never, so **8 of 9** rows are reached. With `createdAt DESC, id DESC` all **9 of 9** are reached. The composer also supports only one sort field (`ComposeRequest.sort`), while saved reports can have several.

### RP-6 Safe runtime ignores grouping and aggregation

`composeReportSql` has no GROUP BY and no aggregate. It receives only column names (`reports.service.ts:1328`). With the flag on, a grouped report silently returns ungrouped rows. This is a functional difference between the engines, not a paging defect. It is listed because a paging design for the safe runtime has to decide what to do with such reports.

### RP-7 Unwired duplicate

`tenant-safe-reports.service.ts:185-200` builds its own SELECT with an optional ORDER BY and no tie-breaker. It cannot run today. If it is ever wired up, it would bring RP-1 and RP-5 back.

## 4. Design rules

1. **Query and validation only.** No table, column, index, constraint, trigger, view or function is created or changed, and no migration is added. Stored report definitions (`reports`, report columns, filters and sorting) are never rewritten. A stored report that is invalid under the new rules is refused when it runs, with a clear error (§5.4); its row is not changed.
2. **The security model is unchanged.** Tenant predicates (the first WHERE term and the ON clauses), REV-045 consistency terms, the F-4 orphan exclusion, source permissions and confidential-column sanitizing stay exactly as they are. The new ORDER BY and count terms use only identifiers from the source registry (`SOURCE_DEFS` and `SourceDef`); no user value is ever interpolated.
3. **Fail as a client error, not a database error.** A report the engine cannot run correctly gets a `400` with a stable, localized code.
4. **One rule set for both engines,** so that turning on the safe runtime later changes nothing a user can see except where §5.6 says so.

## 5. Proposed design

### 5.1 Row key

Each source gets a row key: the `id` of the primary table, then the `id` of each joined table, in join order.

- All 15 tables the engines read have a single-column text primary key `id` (Prisma `String @id @default(uuid())`; checked against `backend/prisma/schema.prisma`).
- **Why the key is unique for the LEFT JOIN chains used here.** For a primary row p and a LEFT JOIN to c, the output is one row (p, c) for each matching c. If no c matches, the output is exactly one row (p, NULL). So (p.id, c.id) is unique: matching c's have distinct ids, and the NULL row occurs only when there is no match. The same argument applies at the next level (`employees_documents_type`: e → d → dt). For many-to-one joins p.id alone is already unique; appending the joined id is harmless and keeps the rule uniform.
- In `ORDER BY`, NULLs compare equal to each other and sort last for `ASC` and first for `DESC`, so the NULL row has a fixed position.
- `id` is `text`. The database's collation is deterministic: two different ids never compare equal (PostgreSQL breaks collation ties bytewise). The order is therefore total. It could differ between two databases with different collations, but never between two reads of the same database.

### 5.2 Legacy engine, ungrouped reports (RP-1)

```
ORDER BY <report sort keys, as today>      -- or <primary>."createdAt" DESC when the report has none
       , <primary>."id"  <dir>
       , <join1>."id"    <dir>            -- joined sources only, in join order
       , <join2>."id"    <dir>
```

- `<dir>` is the direction of the first ORDER BY key: `DESC` for the default order, otherwise the direction of the report's first sort column. This is the same rule as the list fix (`3a01a22`). For random UUIDs the direction has no meaning to the user; it only has to be fixed.
- Columns used only for ordering need not be selected. PostgreSQL allows ORDER BY on unselected columns when the query is neither grouped nor `DISTINCT`.
- The order users see changes only among rows that tie on all of the report's sort keys. Today that order is arbitrary.

### 5.3 Legacy engine, `total` for joined sources (RP-2)

Count exactly what the data query can return:

```
SELECT COUNT(*) AS total FROM <same FROM and JOINs> WHERE <same WHERE>
```

This increases `total` for the 8 one-to-many sources whenever a primary row has two or more matches. Decision **RP-D2** offers alternatives:

- **(a) Recommended.** `total` becomes the row count. An additive response field, `primaryTotal`, carries today's distinct count for anyone who wants "number of employees". The UI keeps showing `rows of total`, which is now consistent.
- **(b)** Keep `total` as it is and add `rowTotal`. Every client that pages must switch fields, and until it does it keeps losing rows.
- **(c)** Change the data query to one row per primary row, aggregating the children. This changes the content of every joined report. Not recommended.

### 5.4 Legacy engine, grouped and aggregated reports (RP-3)

A report is *grouped* if any column is grouped, and *aggregate-only* if no column is grouped but at least one is aggregated.

1. **Validation** at save, preview and run:
   - In a grouped or aggregate-only report, every selected column must be grouped or aggregated. Otherwise: `400 REPORT.GROUPING_INVALID`, naming the column.
   - Every sort key must be a grouped column or an aggregated column. Otherwise: `400 REPORT.SORT_NOT_GROUPED`.
   - A stored report that breaks a rule is **not rewritten**. Running it returns the 400 (today it fails with a server error), and the user fixes it in the builder.
2. **Sort expressions:** a grouped column sorts by its column reference. An aggregated column sorts by its aggregate expression, e.g. `COUNT(e."id")`, not by the raw column. R3 shows that this works. The output alias is not used: an unqualified alias such as `"id"` also matches an input column name, so it is avoided.
3. **Row key for groups:** after the report's sort keys, all grouped columns in GROUP BY order. GROUP BY returns one row per distinct tuple of the grouped columns, NULL included as one group, so the tuple is unique.
4. **Aggregate-only:** exactly one row, so no ORDER BY and no default sort. Removing the fallback is what fixes the second 42803 case.
5. **`total`:** the number of groups.
   ```
   SELECT count(*) AS total FROM (SELECT 1 FROM … WHERE … GROUP BY …) g
   ```
   For an aggregate-only report it is 1.

Decision **RP-D3**: approve this, including returning 400 for stored invalid reports rather than silently dropping the invalid columns or sort keys.

### 5.5 Exports (RP-4)

All options read the rows in one statement, so the export is a consistent snapshot, and use the total order from §5.2–5.4, so the cut-off is repeatable.

- **(a)** Keep the 1,000-row cap. Every truncated export carries a marker: a first line in Excel, a header line in PDF and Word ("First 1,000 of N rows"), plus a response header `X-Report-Truncated: <returned>/<total>`.
- **(b) Recommended.** A separate export cap of 10,000, the same as the safe runtime, applied only by `export()`. Run and preview keep 1,000. The truncation marker is the same as in (a). Before this is approved, the gate must measure memory and time for PDF and Word at 10,000 rows.
- **(c)** Export every row in batches (keyset batches or a cursor). This is a larger change, and it needs limits on time and file size.

Decision **RP-D4**: pick (a), (b) or (c), and the cap value.

**Step 3 result (§14):** the measurement that (b) required was made. Word at 10,000 rows needs 1.7–4.1 GB of extra memory on one 1 GiB production instance, so (b) is not implemented. The marker, common to all three options, is implemented with today's caps (that is option (a)). The cap is a new decision, RP-D4b (§14.1).

### 5.6 Safe runtime (RP-5, RP-6)

1. `ComposeRequest` gains `sorts?: { field, direction }[]`. This is additive; the existing `sort` field keeps working. Every field is validated against `def.fields` and `def.sortFields`, as today.
2. `executeReportTenantSafe` passes the report's saved sorting through `sorts`. Today it is dropped.
3. Default when there is no sort: `def.defaultSort` if defined, otherwise `<primary>."createdAt" DESC`, the same as the legacy engine. All 15 primary tables have `createdAt`.
4. Every composed query ends with the row key of §5.1: `colRef(primaryAlias, 'id')`, then `colRef(join.alias, 'id')` for each `tenantAwareJoins` entry. Identifiers go through the existing `colRef` and `ident` guards.
5. `count(*)` already matches the rows, so it is kept. `primaryTotal` (§5.3a) is added the same way for parity.
6. Grouped and aggregated reports (RP-6). Decision **RP-D6**:
   - **(a) Recommended.** Refuse with `400 REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED`. The service's own rule (`reports.service.ts:1389-1392`) is never to fall back silently to the legacy engine.
   - **(b)** Implement GROUP BY in the composer with the rules of §5.4. This is more work, and the tenant-safe GROUP BY needs its own review.
   - **(c)** Keep today's behaviour of silently returning ungrouped rows. Not recommended.

### 5.7 Unwired `TenantSafeReportsService` (RP-7)

Decision **RP-D7**:

- **(a) Recommended.** `runReport` delegates its SQL to `composeReportSql`, so there is only one SQL builder.
- **(b)** Leave it and record that it must not be wired as it is.
- **(c)** Remove the class and its tests.

### 5.8 Count and rows from one snapshot (optional)

`total` and rows are read by two statements, so a concurrent insert can make them disagree by a row. The fix is to run the count query and the data query in one `REPEATABLE READ READ ONLY` transaction. This costs no lock beyond what the two statements already take. Decision **RP-D8**: include or skip.

### 5.9 Not proposed: keyset (cursor) paging

With a total order, OFFSET paging returns each row exactly once as long as the data does not change between page requests. Inserts and deletes between requests still shift rows; that is inherent to OFFSET. Keyset paging would avoid it. It would need a cursor that encodes the values of user-chosen, multi-column sorts, including NULLs and aggregates, and a new API contract. The UI reads only page 1, and §5.5 reads exports in one statement, so the benefit is limited to deep API paging. Revisit if that becomes a requirement.

## 6. What users and API clients will notice

| Change | Visible effect |
|---|---|
| §5.2 total order | Rows that tie on every sort column keep the same order between runs and across pages. Other rows do not move. |
| §5.3a `total` | One-to-many reports show the real row count, which is larger than today's where a primary row has several matches. The new field `primaryTotal` carries the old number. |
| §5.4 grouped reports | Reports that fail today run. Invalid stored reports get a 400 with a code that names the problem, instead of a server error. Grouped `total` becomes the group count. |
| §5.5 export | The truncation marker appears whenever rows were left out. Under option (b), up to 10,000 rows are exported. |
| §5.6 safe runtime | With the flag on, saved sorts are applied and the order is total. Grouped reports are refused (option a) instead of returning wrong rows. |

## 7. Additive-only compliance

| Rule | How this design meets it |
|---|---|
| DB-01, DB-04 | No database object is created, changed or removed. Queries only reference existing columns (`id`, `createdAt`, report fields). |
| DB-02, DB-05 | No stored row is written. Stored report definitions are read as they are; invalid ones are refused at run time, not repaired (§5.4). |
| DB-03 | Everything is application-level: SQL text, validation and response fields. |
| DB-06 | Implementation goes through the normal gate plus the new tests in §9. |
| DB-07 | Nothing runs against production. |

No new index is needed (§8).

## 8. Performance

- **Extra sort keys:** the sort compares a later key only when all earlier keys tie, so the extra cost is small. The plan shape (top-N heapsort, or a full sort for exports) does not change.
- **One-to-many `COUNT(*)`:** cheaper than today's `COUNT(DISTINCT …)`.
- **Group count:** one extra aggregate pass over the same rows. It runs only for grouped reports.
- **Export cap (option b):** 10× today's rows per export. PDF and Word generation are in memory, so this must be measured before approval (§5.5).

## 9. Test plan for implementation

1. **SQL-shape unit tests** for both builders. Every ORDER BY ends with the row key (§5.1); grouped reports end with the grouped columns; aggregate-only reports have no ORDER BY; and every source in `SOURCE_DEFS` and `TENANT_SAFE_SOURCES` is covered.
2. **A paging harness on PostgreSQL 16 and 18** with synthetic tied data for every source. It walks every page up to `total` and asserts:
   - no row is repeated;
   - the union of pages equals the result of the full query;
   - `total` equals the number of rows the full query returns;
   - the order is the same across two runs.
   It also includes the R4 scenario (an edit between page reads) and a grouped-report case.
3. **API tests:**
   - grouped, aggregate-only and invalid reports, expecting the codes from §5.4;
   - an export with more rows than the cap, expecting the marker and header;
   - `primaryTotal` on a one-to-many source.
4. **Negative controls**, each of which must make the harness fail:
   - remove the row key;
   - revert the count to `COUNT(DISTINCT)`;
   - drop the saved sort in the safe runtime;
   - remove the truncation marker.
5. **The existing security suite, Profile B, the legacy harnesses and the reports isolation tests** must pass unchanged. The tenant predicates are not touched; a static check asserts that the ORDER BY additions use registry identifiers only.

## 10. Decisions needed

| Id | Decision | Recommendation |
|---|---|---|
| RP-D1 | Approve the total order for the legacy engine's ungrouped reports (§5.1, §5.2). | **Approved 2026-12-17, implemented (§12)** |
| RP-D2 | `total` for one-to-many sources (§5.3) | **(a) approved 2026-12-17, implemented (§12)** |
| RP-D3 | Grouped and aggregated reports: validation, sort expressions, group key, group-count total; stored invalid reports refused with 400 (§5.4) | **Approved 2026-12-17, implemented (§13)** |
| RP-D4 | Export cap and truncation marker (§5.5) | **Approved 2026-12-17. Marker implemented (§14); (b) failed its measurement, caps unchanged** |
| RP-D4b | Export cap per format, given the measurement (§14.1) | **(b′) decided 2026-12-17: Excel and PDF 10,000, Word 1,000; implemented (§15)** |
| RP-D5 | Safe runtime: pass the saved sorts, use the legacy default sort, add the row key (§5.6 items 1–5) | **Approved 2026-12-17, implemented (§16)** |
| RP-D6 | Safe runtime with grouped or aggregated reports (§5.6 item 6) | **(a) approved 2026-12-17, implemented (§16)** |
| RP-D7 | Unwired `TenantSafeReportsService` (§5.7) | **(a) approved 2026-12-17, implemented (§16)** |
| RP-D8 | Count and rows in one snapshot (§5.8) | **Approved 2026-12-17, implemented (§18)** |
| RP-D9 | Safe runtime: read the stored filter format (finding RP-8, §16.5) | **(a) approved 2026-12-17, implemented (§17)** |

**Suggested implementation order,** each part approvable on its own:

1. RP-D1 and RP-D2: the smallest change, fixing paging and counts for the engine that runs by default.
2. RP-D3: grouped reports.
3. RP-D4: exports.
4. RP-D5 to RP-D7: the safe runtime, before its flag is enabled anywhere.
5. RP-D8: can go with step 1.

## 11. Evidence

| File | Content |
|---|---|
| `evidence/report-paging/report-pagers-repro.sql` | R1, R1b, R2, R3, R4: today's SQL shapes and the proposed ones, on synthetic data |
| `evidence/report-paging/report-pagers-repro-result.txt` | Output on PostgreSQL 16.15. The 18.3 output is identical apart from the version line. |
| `evidence/report-paging/compose-order-probe.cts` | Calls `composeReportSql` the way `executeReportTenantSafe` does, for every source |
| `evidence/report-paging/compose-order-probe-result.txt` | 24 READY sources, 23 without ORDER BY |

## 12. Step 1 implementation (RP-D1, RP-D2)

Approved by the product owner on 2026-12-17 ("Implement step 1"). RP-D8 was suggested as able to go with step 1 but was not part of the approval, so it is **not** implemented.

**Change,** in `backend/src/reports/reports.service.ts` `executeReport` (the legacy engine) only:

- A report is *plain* when it has no grouped and no aggregated column.
- **Plain reports (RP-D1):** ORDER BY is the report's sort keys, or `<primary>."createdAt" DESC` when it has none, followed by the row key of §5.1: `<primary>."id"`, then the `id` of each joined table in join order. The row key uses the direction of the first ORDER BY key. Identifiers come from `SOURCE_DEFS` only.
- **Count (RP-D2):** one statement now returns `COUNT(*)` and the distinct primary count, over the same FROM, JOINs and WHERE as the data query (tenant predicates and the F-4 orphan exclusion included).
  - A plain report's `total` is `COUNT(*)`.
  - The additive response field `primaryTotal` carries the distinct primary count; for single-table sources it equals `total`.
- **Grouped and aggregate-only reports are unchanged:** same ORDER BY, the same `total` as before, and no `primaryTotal`. They wait for RP-D3. *(Superseded by step 2, §13.)*
- The safe runtime (`compose-sql.ts`) and the unwired `TenantSafeReportsService` are unchanged. They wait for RP-D5 to RP-D7; the safe runtime's flag defaults to off.
- No schema, migration, index, stored-report or frontend change. The UI's "rows of total" line now uses the corrected `total`.

**Tests,** `backend/test/security/tests/74-doc104-report-paging.test.mjs` (4 tests, added to the manifest; the suite now lists 872). They run through the real API on the synthetic fixture.

The seed: 9 tenant-A employees sharing one `createdAt` millisecond and one last name, a tenant-B employee and a soft-deleted employee with the same marker, and 7 documents on 3 of the employees.

| Test | Asserts |
|---|---|
| `D104-RPD1-PAGES-DEFAULT-01` | No report sort. For every page size from 1 to 8, walking all pages returns each own-tenant row exactly once and nothing else. `total` = 9, and the order is `id DESC`. |
| `D104-RPD1-PAGES-SORTED-01` | Sorted by the tied last name ASC. No repeat, and the order is `id ASC`. |
| `D104-RPD2-JOIN-TOTAL-01` | `employees_documents`. `total` = 13 (7 document rows plus 6 NULL-extended rows) and `primaryTotal` = 9. For every page size from 1 to 5, paging up to `total` reaches all 13 rows exactly once. |
| `D104-RPD1-GROUPED-UNCHANGED-01` | A grouped report sorted on its grouped column still runs: one row, COUNT 9, `total` = rows on the page, no `primaryTotal`. *Replaced in step 2 by the RP-D3 tests (§13).* |

**Negative controls,** `negative-controls.mjs` (`evidence/report-paging/step1-negative-controls-result.txt`):

| Control | Mutation | Result |
|---|---|---|
| NC-51 | Remove the row key | **CAUGHT.** On the real app, page size 1 returned the same employee, and the same document row, on several pages. |
| NC-52 | `total` back to the distinct primary count | **CAUGHT.** `total` 9, expected 13. |

The unmutated build passed 4/4, and the authoritative `dist` was unchanged.


## 13. Step 2 implementation (RP-D3)

Approved by the product owner on 2026-12-17 ("Start step 2"). RP-D4 … RP-D8 are **not** implemented.

**Change,** in the legacy engine (`reports.service.ts` `executeReport`), plus a new module `backend/src/reports/report-shape.ts`:

- **Shape.** A report is *grouped* when a known column is grouped, *aggregate-only* when none is grouped but one is aggregated (`isAggregated` and an aggregation type, exactly as the engine has always built its SELECT), and *plain* otherwise. Columns and sort keys whose field is not in `SOURCE_DEFS` are skipped, as before.
- **Validation (§5.4 item 1).** In a grouped or aggregate-only report:
  - every known column must be grouped or aggregated, else `400 REPORT.GROUPING_INVALID`;
  - every known sort key must be a selected column that is grouped or aggregated, else `400 REPORT.SORT_NOT_GROUPED`.
  - `params.column` names the column: its display name, or the field key for an unselected sort key.
- **Aggregation allow-list.** Wherever a column counts as aggregated, its function must be `COUNT`, `SUM`, `AVG`, `MIN` or `MAX`, else `400 REPORT.AGGREGATION_INVALID`.
  - Matching is case-insensitive, and the function is emitted in upper case.
  - Why it was added: the API DTO already restricted the value, but a stored value was interpolated into SQL as it was. This follows design rule 2 (no stored or user value in SQL text).
  - A stored lower-case `count`, which was valid SQL before, keeps working.
- **Where validation runs.**
  - At save (`create`, `update`) and preview (`previewInline`), whichever engine is enabled.
  - At run and export, it runs inside the legacy engine before any SQL.
  - A stored report that breaks a rule is refused there with the 400 (before step 2 it was an HTTP 500). Its rows are **not** rewritten.
- **ORDER BY.**
  - **Plain:** unchanged from step 1.
  - **Grouped:** the report's sort keys come first. A grouped column sorts by its column reference, and an aggregated column by its aggregate expression, e.g. `COUNT(e."id")`. The output alias is never used.
    - Then come all grouped columns, in GROUP BY order: the group key.
    - The key direction follows the first sort key, or `ASC` when the report has none, so the NULL group comes last.
    - There is no `createdAt` fallback.
  - **Aggregate-only:** no ORDER BY.
- **`total`.**
  - **Plain:** unchanged (`COUNT(*)`, plus `primaryTotal`).
  - **Grouped:** the number of groups, `SELECT COUNT(*) FROM (SELECT 1 FROM … WHERE … GROUP BY …)`, over the same FROM, JOINs, tenant predicates, F-4 orphan exclusion and filters as the data query. It was the number of rows on the page.
  - **Aggregate-only:** 1.
  - Grouped and aggregate-only reports return no `primaryTotal`.
- **Localized messages.** The three codes were added to `src/i18n/locales/{en,ar,de,ru,sk,tr}/errors.json`. The builder already shows API errors through `apiError()`.
- **Unchanged:**
  - The tenant-safe runtime and the unwired `TenantSafeReportsService` (RP-D5 … RP-D7). With `TENANT_SAFE_REPORTS_ENABLED=true`, save and preview validation still applies, but running a stored grouped report still goes to the safe runtime, which ignores grouping (RP-6, decision RP-D6).
  - Exports (RP-D4).
  - The builder UI.
  - No schema, migration, index or stored-report change.
- **Not addressed (outside §5.4):** `SUM` or `AVG` on a non-numeric column is still a database error (HTTP 500). The column's type is not checked against the function. I have not driven this case through the API.

**Tests,** in `backend/test/security/tests/74-doc104-report-paging.test.mjs`:
- The step-1 test `D104-RPD1-GROUPED-UNCHANGED-01` is replaced by 5 RP-D3 tests, so the file has 8 tests and the manifest lists 876.
- The seed gives the 9 tied employees license categories that form 7 groups: C1 with 2 rows, C2 … C6 with 1 row each, and NULL with 2 rows. The group counts therefore tie, and only the group key orders them. A tenant-B employee and a soft-deleted employee carry category C1 and must never be counted.
- Requests that expect an answer from the application treat `GENERIC.UNEXPECTED` (an unhandled database error) as the answer under test, the convention of tests 40 and 41. A regression to the former HTTP 500 is therefore an assertion failure, not an infrastructure error.

| Test | Asserts |
|---|---|
| `D104-RPD3-GROUPED-SORTED-AGG-01` | Grouped by category with `COUNT(id)`, sorted by the count `DESC`: a database error before step 2. `total` = 7 and no `primaryTotal`. For every page size from 1 to 6, the groups come exactly once, in the order `NULL:2, C1:2, C6:1 … C2:1`. |
| `D104-RPD3-GROUPED-DEFAULT-01` | The same report with no sort, also a database error before step 2. Ordered by the group key `ASC`, with the NULL group last. `total` = 7 for every page size from 1 to 6. |
| `D104-RPD3-AGGREGATE-ONLY-01` | `COUNT(id)` only, with no sort and with a sort on the count: one row, count 9 (own tenant, live rows), `total` 1. |
| `D104-RPD3-INVALID-DEFINITION-01` | Four invalid definitions are refused at both save and preview with 400 and the code and column named: grouped with a plain column; aggregate-only with a plain column; grouped and sorted on an unselected column; aggregate-only and sorted on `createdAt`. No report is saved. |
| `D104-RPD3-STORED-INVALID-01` | A saved report is changed in the database to break the rules. With the category ungrouped, run and export return `400 REPORT.GROUPING_INVALID`. With the aggregations `MEDIAN` and `COUNT(*) FROM employees --`, run returns `400 REPORT.AGGREGATION_INVALID`. The stored columns are unchanged after each refused run. A stored lower-case `count` runs and returns 7 groups. |

**Negative controls,** `negative-controls.mjs` (`evidence/report-paging/step2-negative-controls-result.txt`). NC-51 and NC-52 keep their step-1 mutations but now anchor on the step-2 code.

| Control | Mutation | Result |
|---|---|---|
| NC-51 | Remove the row key of plain reports | **CAUGHT** (both plain-report paging tests) |
| NC-52 | Plain `total` back to the distinct primary count | **CAUGHT** (`total` 9, expected 13) |
| NC-53 | Skip the grouped and aggregate-only validation | **CAUGHT**. The invalid definition was saved (HTTP 201), and the stored invalid report failed with HTTP 500 `GENERIC.UNEXPECTED`: the RP-3 defect, now reproduced through the API. |
| NC-54 | Remove the group key | **CAUGHT**. Tied groups came back as `C1, NULL, C3, C5, C6, C4, C2` instead of the key order. The unsorted grouped report failed with HTTP 500, because its ORDER BY was left empty. |
| NC-55 | Grouped `total` capped at the page | **CAUGHT** (`total` 1, expected 7) |
| NC-56 | Accept any stored aggregation | **CAUGHT** (`MEDIAN` reached the database: HTTP 500) |

The unmutated build passed 8/8, and the authoritative `dist` was unchanged.

A first run of these controls reported NC-56 as NOT CAUGHT. The tests sent their requests without `app5xxCode`, so the harness classified the HTTP 500 as an infrastructure error. With the convention above, all six controls are caught as assertion failures.

## 14. Step 3 implementation (RP-D4)

Approved by the product owner on 2026-12-17 ("Start step 3"). The recommendation was option (b), "subject to measurement". The measurement came first, and it failed for Word (§14.1), so the cap is **not** raised. What all three options share, the truncation marker, is implemented with today's caps; that is option (a). RP-D4b (the cap) and RP-D5 … RP-D8 are **not** implemented.

### 14.1 Measurement (§5.5, §8)

Probe: `evidence/report-paging/export-cost-probe.cjs`. Result: `evidence/report-paging/export-cost-result.txt`.

- The probe calls the built Excel, PDF and Word writers on synthetic rows: no database, no server.
- Each case ran twice, each run in its own process, pinned to one CPU.
- For comparison, production is 2 instances of `apps-s-1vcpu-1gb`, each with 1 vCPU and 1 GiB of memory (`docs/APP_PLATFORM_DEPLOYMENT.md`).

"Added" is the peak memory of the process minus its memory just before the export. The loaded backend modules alone take about 135–170 MB before any export.

| Format | Rows | Columns | Time | Added memory | File |
|---|---|---|---|---|---|
| Excel | 1,000 | 10 / 25 | 0.4 / 0.6 s | 35 / 50 MB | 75 / 150 KB |
| Excel | 10,000 | 10 / 25 | 1.4 / 3.2 s | 229 / 421 MB | 0.7 / 1.4 MB |
| PDF | 1,000 | 10 / 25 | 0.3 / 0.7 s | 15 / 23 MB | 117 / 549 KB |
| PDF | 10,000 | 10 / 25 | 2.0 / 5.4 s | 32 / 138 MB | 1.2 / 5.5 MB |
| Word | 1,000 | 10 / 25 | 1.1 / 2.4 s | 179 / 409 MB | 63 / 126 KB |
| Word | 10,000 | 10 / 25 | 10.5 / 24.2 s | **1,716 / 4,086 MB** | 0.6 / 1.2 MB |

What this means:
- **Word at 10,000 rows cannot run on a 1 GiB instance.** One such export would exhaust the instance's memory and stop it.
- **Excel at 10,000 rows** adds up to 421 MB with 25 columns. One export fits, but two at once on the same instance may not.
- **PDF at 10,000 rows** adds at most 138 MB and takes up to 5.4 s. It is the only format that fits comfortably.
- **The event loop was never blocked** for more than 42 ms, so other requests are still served during an export. They share the one CPU, though.

**Two existing risks the measurement shows** (both outside RP-D4; neither is changed):
1. **Word at today's cap.** 1,000 rows with 25 columns already adds 409 MB. Two such exports at once on one instance come close to its 1 GiB.
2. **Word in the safe runtime.** The safe runtime caps exports at 10,000 rows, not 1,000. If `TENANT_SAFE_REPORTS_ENABLED` were turned on, one Word export of 10,000 rows would exhaust an instance's memory. That flag must not be enabled before the safe-runtime step (RP-D5 … RP-D7) sets an export cap that suits the format.

**Decision RP-D4b: the export cap per format.** The options:

| Option | Excel | PDF | Word | Notes |
|---|---|---|---|---|
| (a) Keep the cap (implemented) | 1,000 | 1,000 | 1,000 | No change in memory. The marker says when rows were left out. |
| (b′) Raise the cap per format | 10,000 | 10,000 | 1,000 | Takes the measured cost per format into account. Excel at 10,000 × 25 still adds about 420 MB per export. |
| (b″) A cell budget | rows × columns ≤ e.g. 100,000 | the same | 1,000 rows | A wide report gets fewer rows. That keeps memory close to the 10 × 10,000 case. |
| (c) Stream the files | Excel: the ExcelJS streaming writer. PDF: already streams. | — | The `docx` library cannot stream. | The largest change. Word would still need a low cap. |

Recommendation: keep (a) until there is a need for longer exports, then choose (b′) or (b″). Whichever is chosen, the safe runtime needs the same per-format cap before its flag is enabled.

**Decided 2026-12-17: (b′).** Implemented in §15. The cap reaches the safe runtime too, so risk 2 above is closed.

### 14.2 Change

- **Detection.** `export()` (`reports.service.ts`) reads page 1 under the engine's cap, exactly as before. It now also keeps `total`.
  - `exportTruncationOf(returned, total)` reports a truncation when `total > returned`.
  - In the legacy engine, `total` counts rows for plain reports (RP-D2) and groups for grouped reports (RP-D3). An aggregate-only report always has total 1.
  - The safe runtime's `total` is its `count(*)` over the same query. It has no tests in this step, because its flag is off in the suite.
- **Marker in the file.** The line "Only the first N of M rows are included. Narrow the report's filters to export the remaining rows." is localized in the six server export catalogs (`backend/src/common/i18n/locales/*/exports.json`, key `reports.truncated`).
  - **Excel:** row 4, directly above the table header. Row 1 holds the title, so the marker is on the line above the table, not the first line of the sheet.
  - **PDF and Word:** a header line under the title and description.
  - Like the existing historical-orphan note, PDF prints with Helvetica, so Arabic and Cyrillic text does not render in a PDF.
- **Response header.** `X-Report-Truncated: <returned>/<total>` (`reports.controller.ts`).
  - It is not added to the CORS `exposedHeaders`. The builder UI does not read it, and the file carries the marker anyway.
- **Repeatable cut-off.** The rows are the first page of the total order (§12, §13), so two exports of unchanged data hold the same rows.
- **Known limit.** `total` and the rows are read in two statements (RP-D8, not implemented). A write between the two can make the marker's M differ from the rows at that moment by the rows written in between. *Fixed by RP-D8 (§18): both statements now read one snapshot.*
- **Unchanged:**
  - The caps: 1,000 rows in the legacy engine, 10,000 in the safe runtime. *Superseded by RP-D4b (§15).*
  - Run, preview, the safe runtime, the builder UI, and plain, grouped and aggregate-only reports.
  - No schema, migration, index or stored-report change.

### 14.3 Tests

In `backend/test/security/tests/74-doc104-report-paging.test.mjs`. The file now has 10 tests, and the manifest lists 878.

| Test | Asserts |
|---|---|
| `D104-RPD4-EXPORT-TRUNCATED-01` (*reworked in §15 for 10,003 rows*) | 1,003 tied tenant-A employees, more than the 1,000-row cap. Run page 1 returns 1,000 rows with `total` 1,003. In each of Excel, PDF and Word, the export has the header `X-Report-Truncated: 1000/1003` and the line "Only the first 1000 of 1003 rows…" in the file. The text is read from the file: cells in Excel, `document.xml` in Word, and the inflated content streams in PDF. The Excel ID column equals the run's 1,000 IDs, in order. |
| `D104-RPD4-EXPORT-COMPLETE-01` | The 9-row report in each format: no header, no marker, and the Excel ID column holds exactly the 9 own-tenant rows. |

The 1,003 rows are inserted by the test and removed in `after()`. Test files run one at a time (`--test-concurrency=1`), so no other file sees them.

### 14.4 Negative controls

Evidence: `evidence/report-paging/step3-negative-controls-result.txt`. NC-51 … NC-56 were re-run against the 10-test file.

| Control | Mutation | Expected to fail |
|---|---|---|
| NC-57 | The export never reports a truncation: the silent cut-off from before step 3 | `D104-RPD4-EXPORT-TRUNCATED-01` |
| NC-58 | A complete export is also marked (`>=`) | `D104-RPD4-EXPORT-COMPLETE-01` |
| NC-59 | The Excel writer drops the marker line | `D104-RPD4-EXPORT-TRUNCATED-01` |
| NC-60 | The header reports the returned count as the total | `D104-RPD4-EXPORT-TRUNCATED-01` |

Results:
- All ten controls are **CAUGHT**, each as an assertion failure.
- The unmutated build passed 10/10, and the authoritative `dist` was unchanged.

What each new control showed:

| Control | What the test saw |
|---|---|
| NC-57 | No header on the capped export |
| NC-58 | A complete export marked `9/9` |
| NC-59 | No marker line in the Excel file |
| NC-60 | The header said `1000/1000` |

NC-51 … NC-56 were caught as in step 2. Two of them also failed one more test, for an expected reason:
- **NC-51** also failed the one-to-many paging test, which needs the row key too.
- **NC-54** also failed the stored-invalid test. Its final lower-case `count` run is a grouped report, and with no group key it was left with an empty ORDER BY, which gave HTTP 500.

Under NC-51, `D104-RPD4-EXPORT-TRUNCATED-01` still passed. Without the row key, the export happened to return the same rows as the run, because both use the same plan. So that test's order check does not protect the row key; NC-51's paging tests do.

## 15. RP-D4b implementation: export cap per format

Decided by the product owner on 2026-12-17: option (b′) from §14.1, "Excel PDF 10000". RP-D5 … RP-D8 are **not** implemented.

**Change** (`reports.service.ts`):
- **The caps.** `REPORTS_EXPORT_MAX_ROWS` sets the rows one export may hold: Excel 10,000, PDF 10,000, Word 1,000.
- **Where it applies.** `export()` reads page 1 with the cap of its format, under both engines:
  - **Legacy engine:** the export passes its cap as `rowCap` to `executeReport`. `clampRunLimit` clamps to it instead of 1,000.
  - **Safe runtime:** its limit is clamped the same way. A Word export there now holds 1,000 rows instead of 10,000, which closes existing risk 2 in §14.1. Excel and PDF stay at 10,000.
  - The safe runtime's fallback to the legacy engine keeps the same cap.
- **Run and preview are unchanged.** They don't pass a cap, so they keep 1,000 rows and 50 rows. `rowCap` is set only by the server; a client `limit` can never raise it.
- **An unknown format** is now refused before the report runs, not after.
- **PDF row numbers.** The PDF row-number column was a fixed 24 pt. At 10,000 rows the last number, `10000`, wrapped onto two lines ("1000", then "0"); the new test found this.
  - The column now widens to fit the highest row number, and only when that number doesn't fit.
  - Up to 9,999 rows the layout is unchanged.
- **Marker and header** (§14) are unchanged; they now report the cap of the format, e.g. `10000/10003`.
- **Static check.** `scripts/reports-phase-a-check.mjs` matched the exact text `this.clampRunLimit(opts.limit)` in `executeReport` and failed on the new call.
  - It now requires `this.clampRunLimit(opts.limit, rowCap)`.
  - It also checks two defaults: `rowCap` defaults to `REPORTS_RUN_MAX_LIMIT`, and so does `clampRunLimit`'s maximum. A change that quietly raised run and preview above 1,000 rows would therefore fail the check.

**Cost** (§14.1, per export, 10 / 25 columns):
- Excel at 10,000 rows: about 229 / 421 MB extra and up to 3.2 s.
- PDF at 10,000 rows: about 32 / 138 MB extra and up to 5.4 s.
- Word stays at 1,000 rows (179 / 409 MB).
- Two wide Excel exports at the same time on one 1 GiB instance can still come close to its memory. Nothing limits how many exports run at once; that would be a separate change.

**Tests** (`74-doc104-report-paging`, still 10 tests; manifest 878):

| Test | Asserts |
|---|---|
| `D104-RPD4-EXPORT-TRUNCATED-01` (reworked) | 10,003 tied tenant-A employees are inserted in one statement and removed in `after()`. Run with `limit` 10,000 still returns 1,000 rows (`limit` 1,000, `total` 10,003). Each export carries its format's cap in the header and the marker: Excel and PDF `10000/10003`, Word `1000/10003`. The Excel ID column equals the first 10,000 IDs of the run order (pages 1–10). PDF row numbers end at `10000`, printed whole on one line. Word has 1,000 data rows. |
| `D104-RPD4-EXPORT-COMPLETE-01` | Unchanged: a 9-row export carries no marker and no header. |

**Negative controls** (`evidence/report-paging/rpd4b-negative-controls-result.txt`; NC-51 … NC-60 re-run with them):

| Control | Mutation | Expected to fail |
|---|---|---|
| NC-61 | The Excel cap back to 1,000 | `D104-RPD4-EXPORT-TRUNCATED-01` |
| NC-62 | The Word cap raised to 10,000 | `D104-RPD4-EXPORT-TRUNCATED-01` |
| NC-63 | The run cap (`REPORTS_RUN_MAX_LIMIT`) raised to 10,000 | `D104-RPD4-EXPORT-TRUNCATED-01` |
| NC-64 | The PDF row-number column fixed at 24 pt again | `D104-RPD4-EXPORT-TRUNCATED-01` |

Results:
- All 14 controls are **CAUGHT** as assertion failures.
- The unmutated build passed 10/10 in both runs, and the authoritative `dist` was unchanged.

What the new controls showed:

| Control | What the test saw |
|---|---|
| NC-61 | Excel header `1000/10003`, expected `10000/10003` |
| NC-62 | Word header `10000/10003`, expected `1000/10003` |
| NC-63 | Run with `limit` 10,000 returned 10,000 rows |
| NC-64 | PDF row numbers did not end at a whole `10000` |

With 10,003 rows, NC-51 (the row key removed) now also fails `D104-RPD4-EXPORT-TRUNCATED-01`: the Excel rows no longer match the run order. In step 3, with 1,003 rows, that test still passed under NC-51 (§14.4). So the export test now protects the row key too.

**A miss on the first run, and its fix.** NC-63's first mutation raised only `clampRunLimit`'s default maximum. It was **NOT CAUGHT**, because `run()` and `executeReport()` each clamp to 1,000, so one layer alone changes nothing. I replaced it with a mutation of the run cap itself. Run 2 caught it, and both runs are in the evidence file.

## 16. Step 4 implementation: the safe runtime (RP-D5, RP-D6, RP-D7)

Approved by the product owner on 2026-12-17 ("Start step 4"), with the recommended options: RP-D5 as proposed, RP-D6 (a), RP-D7 (a). RP-D8 is **not** implemented.

The safe runtime runs only with `TENANT_SAFE_REPORTS_ENABLED=true`. The flag is off by default and in production, so nothing a user can see changes with this step.

### 16.1 Change

**The composer** (`backend/src/saas/reports/runtime/compose-sql.ts`):
- **Sort keys (§5.6 items 1 and 3).** `ComposeRequest.sorts` is a new, optional list of sort keys. The order comes from the first of these that is set:
  1. `sorts`;
  2. the existing single `sort`;
  3. the source's `defaultSort`;
  4. `<primary>."createdAt" DESC`, the legacy engine's default.

  Every field is still checked against `def.fields` and `def.sortFields`.
- **Row key (§5.6 item 4).** Every statement ends with the row key from §5.1: the primary table's `id`, then the `id` of each joined table, in join order. It takes the direction of the first sort key, or `DESC` when the default order applies. Identifiers go through `colRef`.
- **Counts (§5.6 item 5).** The count statement returns two numbers:
  - `n`, the number of rows the data query returns;
  - `primaryTotal`, the number of distinct primary rows. For a source without joins this is `count(*)`.
- **`fromWhere`.** The composer also returns the shared `FROM … WHERE …` text. The orphan summary (doc 100 F-4) used to cut it out of the count statement; it now uses this text, so changing the count statement cannot break the summary.
- **`offset`.** A new, optional row offset, for the unwired service (RP-D7). When it is set, `page` does not move the window.

**The adapter** (`executeReportTenantSafe` in `reports.service.ts`):
- **Saved sort keys.** It passes the report's saved sort keys, in their stored order (they used to be dropped, RP-5). The rules are the legacy engine's: a key whose field the source does not know is skipped, and any direction other than `DESC` counts as `ASC`.
- **Grouped reports (RP-D6 (a)).** A grouped or aggregate-only report is refused with `400 REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED` before any SQL runs. It used to come back as ungrouped rows (RP-6).
  - "Grouped" and "aggregate-only" use the RP-D3 definition (`reportShape`): only columns the source knows count, and an aggregated column needs an aggregation function.
  - The report is never passed to the legacy engine instead. The service's existing rule is that the safe runtime never falls back silently.
  - The message is localized in all six error catalogs.
- **`primaryTotal`.** The adapter returns it, like the legacy engine does for plain reports.

**The unwired service** (`TenantSafeReportsService.runReport`, RP-D7 (a)):
- Its statement now comes from `composeReportSql`. It used to build its own, with an optional ORDER BY and no row key (RP-7).
- So it now has the saved order and row key, renders joins from their structured form, and checks the source's allow-lists.
- Its own checks are unchanged: the flag, the source status, the tenant context and the platform-admin bypass. Its signature is unchanged too.
- It is still not wired into any module.

**Unchanged:**
- The legacy engine.
- The tenant term, the REV-045 consistency terms and the F-4 orphan exclusion. They come from the same code, in the same place.
- The source registry; no source definition changed.
- Run, preview and export caps.
- The flag defaults.
- No schema, migration, index or stored-report change.

### 16.2 Tests

These tests are in `75-doc104-safe-runtime-paging`, 7 new tests (manifest 885).

The suite's server refuses to start with the safe-runtime flag set (`lib/server.mjs`), and that guard is not loosened. So the tests drive the compiled services in-process against the fixture database:
- `ReportsService.executeReport`, with a flag stub, inside a tenant-A request context;
- `TenantSafeReportsService`;
- the composer.

The tests load the build through `DIST_DIR`, so the negative-control runner swaps in its mutated copy.

Every adapter test also checks that the statement came from the safe runtime:
- the safe composer's tenant term is present;
- no legacy tagged query ran.

The data is 9 tenant-A employees that share one `createdAt` and one last name. Tenant-B and soft-deleted rows carry the same marker and must never appear.

| Test | Asserts |
|---|---|
| `D104-RPD5-SAFE-DEFAULT-ORDER-01` | No sort, page sizes 1–8: every row exactly once, in `id DESC` order. `total` and `primaryTotal` are both 9. |
| `D104-RPD5-SAFE-SAVED-SORTS-01` | The saved sort keys are used: `firstName DESC`, a tied first key followed by `firstName ASC`, a tied `lastName ASC` (row key `id ASC`), and an unknown key that is skipped. Each case is checked at page sizes 2, 4 and 9. |
| `D104-RPD5-SAFE-EDIT-BETWEEN-PAGES-01` | The R4 scenario: after page 1 is read, a row on page 1 gets a new row version, and pages 2–3 are read. No row repeats or goes missing. Three rounds. |
| `D104-RPD5-SAFE-JOIN-TOTAL-01` | `employees_documents` at page sizes 1–5: `total` 13 (7 documents plus 6 rows for employees without one), `primaryTotal` 9, every pair exactly once. |
| `D104-RPD5-COMPOSER-ALL-SOURCES-01` | All 24 READY sources, each with no sort, one key `ASC` and one key `DESC`. The ORDER BY is exactly the expected keys followed by the row key. The data and count statements run on the fixture schema. |
| `D104-RPD6-SAFE-GROUPED-REFUSED-01` | Grouped, aggregate-only and grouped-column-only reports get `400 REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED` with no statement run. Positive control: a column marked aggregated but without a function is plain, and runs. |
| `D104-RPD7-SERVICE-DELEGATES-01` | Each statement the service hands to its adapter is identical to `composeReportSql`'s for the same request. Paging by offset reaches every row once. The caller's order is used. A two-join source ends with the full row key. |

### 16.3 Negative controls

Each control mutates a disposable copy of the build (`evidence/report-paging/step4-negative-controls-result.txt`):

| Control | Mutation | Expected to fail |
|---|---|---|
| NC-65 | The row key is no longer appended | `…SAFE-DEFAULT-ORDER-01`, `…COMPOSER-ALL-SOURCES-01` |
| NC-66 | The adapter drops the saved sort keys again | `…SAFE-SAVED-SORTS-01` |
| NC-67 | No `createdAt DESC` default | `…COMPOSER-ALL-SOURCES-01` |
| NC-68 | The grouped-report refusal is removed | `D104-RPD6-SAFE-GROUPED-REFUSED-01` |
| NC-69 | `primaryTotal` counts every joined row | `…SAFE-JOIN-TOTAL-01` |
| NC-70 | The unwired service drops the caller's order | `D104-RPD7-SERVICE-DELEGATES-01` |
| NC-71 | The row key is always `DESC` | `…SAFE-SAVED-SORTS-01`, `…COMPOSER-ALL-SOURCES-01` |

Results:
- All 7 controls are **CAUGHT** as assertion failures.
- The unmutated build passed 7/7, and the authoritative `dist` was unchanged.

What the tests saw:

| Control | Observation |
|---|---|
| NC-65 | Without the row key, every row ties on `createdAt`. At page size 1 one employee came back three times, so pages repeat rows. The edit-between-pages test, the saved-sort test and the composer test fail too. |
| NC-66 | `firstName DESC` came back in `id DESC` order (`F2,F3,F6,…`): the saved key was ignored, as before this step. |
| NC-67 | The default ORDER BY was `"e"."id" DESC` without `"e"."createdAt" DESC`. |
| NC-68 | The grouped report ran without an error and returned rows. |
| NC-69 | `primaryTotal` was 13 instead of 9 on the joined source. |
| NC-70 | The service's statement no longer had `ORDER BY "e"."firstName" DESC`. |
| NC-71 | A tied `lastName ASC` came back in `id DESC` order, and the composed key read `"e"."id" ASC, "e"."id" DESC`. |

### 16.4 What a user would notice with the flag on

- Saved sort keys now apply, and paging neither repeats nor skips rows.
- `primaryTotal` is now returned.
- A grouped or summary report gets a clear 400 message instead of ungrouped rows.

### 16.5 Finding RP-8: the safe runtime cannot read a stored filter (fixed by RP-D9, §17)

While building the step 4 tests I found a defect that step 4 does not cover. **Fixed:** RP-D9 (a) was approved the same day and is implemented in §17. The text below is the finding as it was recorded.

**The defect.** Stored report filters have the shape `fieldName` / `operator` (`eq`, `like`, `in`, `between`, …) / `value` / `value2` / `valueType` (`report_filters`). The adapter maps them as `field: f.columnName ?? f.field` and `op: f.operator ?? f.op ?? '='`.

So for a stored filter the field is `undefined`, and the composer throws `unknown field: undefined`. That error is a plain `Error`, so it reaches the client as an HTTP 500. The legacy engine's operator names (`eq`, `like`, …) are not mapped either.

**Evidence.** The probe `evidence/report-paging/safe-filter-format-probe.cjs` uses no database; its result is in `safe-filter-format-result.txt`:
- A stored `eq` or `like` filter fails with `unknown field: undefined` and no HTTP status.
- The same filter in the composer's own format produces `"e"."lastName" = $2`.
- A report without filters runs.

**Consequence.** With `TENANT_SAFE_REPORTS_ENABLED=true`, every saved report that has a filter fails. The step 4 tests use the composer's own filter format (noted in the test file). **The flag must stay off until this is fixed.**

**Decision RP-D9:**
- **(a) Recommended.** Map the stored format in the adapter, as the legacy engine reads it:
  - `fieldName` to `field`;
  - `eq`/`ne`/`gt`/`gte`/`lt`/`lte` to `=`/`!=`/`>`/`>=`/`<`/`<=`;
  - `like` to `ILIKE '%v%'`;
  - `in` to `IN` over the comma-separated values;
  - `between` to `BETWEEN value AND value2`;
  - `is_null` and `is_not_null`;
  - values cast by `valueType`.

  An operator outside this list, or an unknown field, gets a 400, not a 500. This is query-only, with tests and controls like step 4.
- **(b)** Leave it, and record that the flag must not be enabled.

Before the flag is enabled anywhere, a parity review of both engines over every source and filter would also be worth doing. One difference is already known: the safe `agencies` source has no `contactPerson` field. That is outside this step and is not changed.

## 17. RP-D9 implementation: the safe runtime reads stored report filters

Approved by the product owner on 2026-12-17 ("Fix safe filters"), option (a) of §16.5. This fixes finding RP-8.

The safe runtime still runs only with `TENANT_SAFE_REPORTS_ENABLED=true`, which is off by default and in production. Nothing a user can see changes with this step.

### 17.1 Change

**New module** `backend/src/reports/safe-report-filters.ts`. Its `safeFiltersOf` reads a stored filter (`fieldName`, `operator`, `value`, `value2`, `valueType`) the way the legacy engine reads it, and returns the composer's format (`field`, `op`, `value` or `values`). It is pure: no database access.

| Stored operator | Composer | Value |
|---|---|---|
| `eq` `ne` `gt` `gte` `lt` `lte` | `=` `!=` `>` `>=` `<` `<=` | `value`, cast by `valueType` |
| `like` | `ILIKE` | `%value%` |
| `in` | `IN` | `value` split on `,`, each trimmed and cast |
| `between` | `BETWEEN` | `value` and `value2`, each cast |
| `is_null`, `is_not_null` | `IS NULL`, `IS NOT NULL` | none |

The cast is the legacy engine's (`castValue`): `number` with `Number`, `boolean` as `=== 'true'`, `date` with `new Date`, otherwise text.

**The adapter** (`executeReportTenantSafe` in `reports.service.ts`) now calls `safeFiltersOf(report.filters, def.fields)`. It used to read `columnName`/`field` and pass the operator through unchanged, so every stored filter failed (§16.5).

**Refusals.** A filter the safe runtime cannot apply refuses the whole report with a 400, before any SQL runs. It is never dropped, because dropping a filter would widen the result. Each code is localized in all six error catalogs.

| Code | When | Params |
|---|---|---|
| `REPORT.FILTER_FIELD_UNKNOWN` | The source has no such field, or the field is empty | `field` |
| `REPORT.FILTER_OPERATOR_UNSUPPORTED` | The operator is not in the table above, or is missing | `field`, `operator` |
| `REPORT.FILTER_VALUE_INVALID` | A `number` or `date` value that is blank or does not parse; `between` without `value2`; or a value the composer's SQL guard (`looksLikeUnsafeSql`) would refuse | `field` |

The composer's own checks stay in place behind this: the field allow-list, the operator allow-list, the value guard and bound parameters. Before this step the guard's refusal was a plain `Error`, so it surfaced as a 500; the adapter now checks first and returns the 400.

**Unchanged:**
- The legacy engine and how it reads filters.
- The composer, the tenant term, the REV-045 consistency terms and the F-4 orphan exclusion.
- The source registry, the caps and the flag defaults.
- No schema, migration, index or stored-report change.

### 17.2 Where the safe runtime now differs from the legacy engine

For the filters both engines can apply, they select the same rows; the tests in §17.3 compare them directly. Where the legacy engine cannot apply a filter, it skips the filter silently or lets the database decide. The safe runtime refuses instead:

| Stored filter | Legacy engine | Safe runtime |
|---|---|---|
| Field the source does not know | Filter skipped: the report shows more rows | 400 `FILTER_FIELD_UNKNOWN` |
| Operator not in the list | Filter skipped | 400 `FILTER_OPERATOR_UNSUPPORTED` |
| `between` without `value2` | Filter skipped | 400 `FILTER_VALUE_INVALID` |
| `number` value that does not parse | `NaN` is sent to the database. For `gt` the report returns no rows (NC-77 showed this) | 400 `FILTER_VALUE_INVALID` |
| `date` value that does not parse | An invalid `Date` is passed to the query; it cannot be serialized, so the run fails (not covered by a test) | 400 `FILTER_VALUE_INVALID` |
| Value with SQL comment or statement markers | Bound as a parameter and run | 400 `FILTER_VALUE_INVALID` (the composer's guard) |

These are deliberate: they are failures that would otherwise give a wrong or wider result without saying so. A stored report that the legacy engine runs with a skipped filter will get a 400 once the flag is on. The parity review (§17.5) should count how many stored reports that affects.

**Probe.** The probe from §16.5 was rerun on this build (`evidence/report-paging/safe-filter-format-result.txt`, before and after):
- A stored `eq` filter now produces `"e"."lastName" = $2`, and a stored `like` filter `"e"."lastName" ILIKE $2`.
- The composer's own format (`field`/`op`), which a stored report never has, now gets a 400 `FILTER_FIELD_UNKNOWN`: it has no `fieldName`.

### 17.3 Tests

These are in `75-doc104-safe-runtime-paging`, now 9 tests (manifest 887). They run in-process, as in §16.2.

The step 4 tests now use the stored filter format too, so the paging, sort and join tests also run through `safeFiltersOf`. The RP-D7 test keeps the composer's format, because the unwired service takes that format.

The data gains, per employee `E1` … `E9`:
- `yearsExperience` = i;
- `dateOfBirth` = 1980-01-0i;
- `licenseCategory` set for i ≤ 3, null otherwise.

| Test | Asserts |
|---|---|
| `D104-RPD9-SAFE-STORED-FILTERS-01` | 19 stored filters: `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `like` (substring and case-insensitive), `in` (with spaces around the values), `between`, `is_null`, `is_not_null`; number `gt`/`between`/`in`; date `gte`/`between`; the enum `status` with `eq`; and two filters together. Each case must select exactly the expected employees. It must also select exactly what the legacy engine selects for the same report, run in-process with the flag off (only legacy tagged queries ran). |
| `D104-RPD9-SAFE-FILTER-REFUSED-01` | 9 filters the safe runtime cannot apply: unknown field, unsupported operator, missing operator, a number that does not parse, an empty number, a date that does not parse, `between` without `value2`, `/* */` in a value, `; DROP TABLE` in an `in` list. Each is a 400 with the expected code and params, and no SQL statement ran. |

### 17.4 Negative controls

Each control mutates a disposable copy of the build (`evidence/report-paging/rpd9-negative-controls-result.txt`):

| Control | Mutation | Expected to fail |
|---|---|---|
| NC-72 | The adapter drops every stored filter | `…STORED-FILTERS-01`, `…FILTER-REFUSED-01` |
| NC-73 | `ne` maps to `=` | `…STORED-FILTERS-01` |
| NC-74 | The `like` value is no longer wrapped in `%` | `…STORED-FILTERS-01` |
| NC-75 | The adapter no longer checks the value before the composer | `…FILTER-REFUSED-01` |
| NC-76 | The unknown-field refusal is removed | `…FILTER-REFUSED-01` |
| NC-77 | The number parse check is removed | `…FILTER-REFUSED-01` |

Results:
- All 6 controls are **CAUGHT** as assertion failures.
- The unmutated build passed 9/9, and the authoritative `dist` was unchanged.

What the tests saw:

| Control | Observation |
|---|---|
| NC-72 | `eq` returned all 18 tenant-A employees instead of 1, and an unknown field ran without error. The step 4 paging tests failed too, because their filter is now in the stored format. |
| NC-73 | `ne` returned 1 row instead of 8. |
| NC-74 | `like '5'` returned no rows instead of 1. |
| NC-75 | A value with `/* */` reached the composer's guard, which threw a plain `Error`: a 500 instead of a 400. |
| NC-76 | An unknown field reached the composer, which threw `unknown field`: a 500 instead of a 400. |
| NC-77 | `gt 'abc'` on a number ran with `NaN` and no error. That is the legacy behaviour, and it returns a wrong result without saying so. |

### 17.5 What remains

- **RP-D8** (count and rows in one snapshot) is open. *Implemented since (§18).*
- **The flag stays off.** Before `TENANT_SAFE_REPORTS_ENABLED` is enabled anywhere, a parity review of both engines over every source, field and stored report is still recommended:
  - Known so far: the safe `agencies` source has no `contactPerson` field.
  - The stored reports that the stricter filter rules in §17.2 would refuse.
  - Enabling the flag is a separate decision; no step here enables it.
  - *Done since: the parity review is `105` (2026-12-17). It found eight differences, three of which change which rows a user sees (PR-01 soft-deleted agencies, PR-02 NULL-stamped rows, PR-03 the agency restriction); each needs a decision before the flag is enabled. PR-01 was implemented 2026-12-17, PR-02 and PR-03 on 2026-12-18 (`105` §8 – §10).*

## 18. RP-D8 implementation: count and rows in one snapshot

Approved by the product owner on 2026-12-17 ("Start RP-D8"), as proposed in §5.8. With this, every decision in §10 is decided and implemented.

### 18.1 Change

**New module** `backend/src/reports/report-snapshot.ts`. Its `inReportSnapshot(prisma, fn)` runs `fn` on the client of one interactive Prisma transaction. The transaction's first statement is `SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`.
- **REPEATABLE READ:** every statement in the transaction sees the snapshot taken at its first query. A row another request commits in between is invisible to all of them.
- **READ ONLY:** a report never writes, and PostgreSQL now refuses any write in this transaction.
- **No retries needed:** a read-only transaction at REPEATABLE READ cannot fail with a serialization error.
- **No extra locks:** the statements take the same locks they took before.
- **Connections:** the statements share one pooled connection instead of borrowing one each.
- **`maxWait`** (waiting for a pooled connection) is the pool's own connect timeout, `PG_POOL_CONNECT_MS` (default 5 s), as before.
- **`timeout`** is 300 s, Node's default request timeout, so the transaction adds no limit the server does not already apply. Prisma's default of 5 s would have been a new limit, so it is not used. An export builds its file after the transaction ends, not inside it.

**Both engines** now run every statement of a report page through it (`reports.service.ts`):

| Engine | Statements in the snapshot |
|---|---|
| Legacy (`executeReport`) | The count (`total` and `primaryTotal`, or the number of groups), the rows, and for `attendance` the historical-orphan summary (doc 100 F-4). An aggregate-only report has no count statement. |
| Safe runtime (`executeReportTenantSafe`) | The rows, the count, and for `attendance` the orphan summary. |

Run, preview and export all go through these two functions, so all three read one snapshot. The export truncation marker from §14 ("M of N rows") now always matches the file; its known limit is gone.

**Unchanged:**
- Every SQL statement's text, parameters and tenant terms. Only the client they run on changed.
- Caps, ordering, filters, the source registry and the flag defaults.
- No schema, migration, index, role or setting change. `SET TRANSACTION` applies to this one transaction only.

**Not in scope:**
- The dashboard statistics (`getDashboard`). Those are separate counts, not a report page.
- The unwired `TenantSafeReportsService`, which ignores its count statement.

### 18.2 Tests

New file `76-doc104-report-snapshot` with 2 tests (manifest 889). It runs in-process like test 75, because a write has to land exactly between two statements of one report.

A shared helper, `test/security/lib/report-recording.mjs`, records every statement:
- on the client or inside a transaction;
- with the transaction it ran in.

Test 75 now uses it too. Its recording wrapper only saw the top-level client, so it would have seen none of the statements. Its refusal checks now also count a transaction that was opened as work done before the refusal.

| Test | Asserts |
|---|---|
| `D104-RPD8-ONE-SNAPSHOT-01` | Six cases, all of which must run in one transaction:<br>• legacy plain, grouped, aggregate-only and `attendance`;<br>• safe plain and `attendance`.<br><br>For each case:<br>• the transaction has a 300 s timeout;<br>• PostgreSQL reports `transaction_isolation` = `repeatable read` and `transaction_read_only` = `on` inside it;<br>• its first statement is the `SET TRANSACTION`;<br>• every report statement ran inside it, with the expected number (1, 2 or 3) and from the expected engine. |
| `D104-RPD8-WRITE-BETWEEN-STATEMENTS-01` | Another connection commits a write after the report's first statement and before its next one:<br>• an insert, for legacy plain and safe plain;<br>• a soft delete, for both;<br>• a new group, for legacy grouped.<br><br>`total`, `primaryTotal` and the rows must all equal the state when the report began. A check confirms that the write really committed. |

### 18.3 Negative controls

Each control mutates a disposable copy of the build (`evidence/report-paging/rpd8-negative-controls-result.txt`):

| Control | Mutation | Expected to fail |
|---|---|---|
| NC-78 | The `SET TRANSACTION` is removed (the transaction runs at READ COMMITTED) | `…ONE-SNAPSHOT-01`, `…WRITE-BETWEEN-STATEMENTS-01` |
| NC-79 | `READ ONLY` is dropped | `…ONE-SNAPSHOT-01` |
| NC-80 | The legacy data query runs outside the transaction | both |
| NC-81 | The safe count query runs outside the transaction | both |
| NC-82 | No transaction at all: each statement runs on its own, as before RP-D8 | both |

Results:
- All 5 controls are **CAUGHT** as assertion failures.
- The unmutated build passed 2/2, and the authoritative `dist` was unchanged.

What the tests saw:

| Control | Observation |
|---|---|
| NC-78 | PostgreSQL reported `transaction_isolation` `read committed`. With a row inserted between the legacy count and rows, `total` was 6 and the rows were 7. |
| NC-79 | PostgreSQL reported `transaction_read_only` `off`. |
| NC-80 | The legacy data query ran outside the transaction. `total` was 6 and the rows were 7. |
| NC-81 | The safe count ran outside the transaction. `total` was 8 and the rows were 7. |
| NC-82 | No transaction began. `total` was 6 and the rows were 7: the defect §5.8 described, reproduced. |

A first run of the same controls was also all caught. In that run, NC-79 was caught by the check on the `SET` statement's text, which ran first. The test now checks the settings PostgreSQL reports first, so the evidence for NC-79 comes from the database itself.

### 18.4 What a user would notice

Nothing, unless another request writes while a report runs. When it does:
- `total` and the rows of the page now always agree;
- an export's truncation marker matches its file;
- an `attendance` report's orphan summary describes the same moment as its rows.

### 18.5 What remains

- No open decision in §10.
- **The safe runtime's flag stays off** until the parity review of both engines (§17.5). *The review is `105`; PR-01, PR-04 and PR-05 are implemented (§8 there), PR-02 and PR-03 as well (§9 and §10 there, 2026-12-18), and PR-06 and PR-07 (§11 there, 2026-12-18); PR-08 is recorded only. Every parity finding is decided.*
