# Phase 2C follow-up · Financial review and verification

19 December 2026 · Baseline [ed2f522](https://github.com/palcertcom/tempworks_palcert/commit/ed2f52202857da9ea017a8e724d8533bb5f9d53a) · Draft PR #1

The owner requested faster financial review and completion of the remaining synthetic checks. The [first checkpoint](108-PHASE-2C-REPORT-COMPATIBILITY-AND-CUTOVER-READINESS.md) retains the original findings, access matrix, source inventory, approval boundaries and recovery plan.

## What changed

The [review service](../../backend/src/finance/platform-financial-review.service.ts) now makes one financial read in the existing read-only, repeatable-read transaction. Previously, each of four statements could independently expand the same ownership expression many times per row.

- Resolve distinct entity type and ID pairs using the same ownership function as the reporting engine. The type is part of the key. Retain missing and soft-deleted parents. A left join preserves a record even when no parent resolves.
- Materialize this lookup and the filtered, classified population within the statement. There is no persistent object or cache. A given record still appears once even if both sides match the selected tenant.
- Derive class counters over the tenant scope. Derive per-currency buckets, attributable tenant sums and the requested page over the class-filtered scope. Order by date descending and ID ascending both when selecting the page and assembling the result. Fetch display details for that page only.
- Convert numeric amounts to decimal text before JSON aggregation. Transport timestamps as epoch milliseconds and restore dates at the service boundary. Empty selections produce arrays. The role checks, permission and tenant validation, no-store response and awaited audit before release remain intact. The tenant lookup and audit are separate from the single financial read.

[Plans](evidence/phase-2c-r2/plans.json) cover 10,000 fictional records and background rows. The all-records plan went from four financial statements and 567,741 summed index-node loops to one statement and 148 loops. These are counts of plan-node executions. They do not represent distinct reads from disk. The optimized query still reads the active population and may spill to temporary storage. Improvement depends on the ratio of distinct parent keys to transactions.

## Measurements

[Service timings](evidence/phase-2c-r2/review.json) include the existing audit and exclude network and browser rendering. The workload reuses fictional parent identities across 100,000 financial rows plus 36 unrelated seed rows. Same deterministic generator and PostgreSQL 18.3, one warm-up per scenario on a shared worker. The first comparison used three previous and 20 revised timed requests per scenario. Concurrent jobs affect timing. The original checkpoint saw a higher first-page median of 15.8 seconds.

| Review case | Previous median, ms | Revised median, ms | Revised p95, ms |
|---|---:|---:|---:|
| First 25 | 7295.54 | 412.54 | 538.11 |
| Conflicts | 13164.18 | 277.15 | 480.25 |
| Tenant | 14770.19 | 384.37 | 644.85 |
| Final page | — | 526.60 | 772.61 |

Five batches of three simultaneous tenant reads returned identical responses. Batch median was 554.29 ms and maximum 946.22 ms. This small exercise establishes neither production capacity nor a service-level objective.

## Correctness and coverage

- [Suite 80](../../backend/test/security/tests/80-phase2b-platform-financial-review.test.mjs) also compares every ordered ID and UTC timestamp across pages against independently read fixture rows. The original accounting, authorization, failure simulation and 28-table preservation tests still apply.
- [Suite 76](../../backend/test/security/tests/76-doc104-report-snapshot.test.mjs) now includes direct grouped and aggregate-only snapshots and a second connection committing an insert or a soft deletion between grouped data and count. The newly tested shapes use direct calls with the switch off.
- [Suite 79](../../backend/test/security/tests/79-phase2a-report-compatibility.test.mjs) checks the four share ranks, loss of a share, owner rights, public fallback and the tenant fence via the service with a test share lookup. Existing HTTP cases verify persisted shares. This avoids changing stored permissions. The shared [PDF reader](../../backend/test/security/lib/pdf-table.mjs) now checks summary columns, amounts, order and clipping alongside spreadsheet and Word checks. It covers the tested English labels and numeric cells.
- [Large join](evidence/phase-2c-r2/joins.json) exercises 10,034 document groups for one fictional employee. Both report implementations agree on the first and last pages and truncation metadata at 1,000 and 10,000. The existing writers separately rendered bounded 250-row samples. Live safe downloads and activation remain outside the authorized work.
- The legacy digest test compared a UTC timestamp without a zone with a zoned instant, which made the result sensitive to the session timezone. [Suite 61](../../backend/test/security/tests/61-phase7a-notifications.test.mjs) now converts the instant explicitly to UTC and still demands exactly one row. No notification behavior changed. In the first non-UTC retest the digest check passed, while a new assertion in suite 81 expected a bare alias. The actual SQL quotes that alias. The corrected assertion still requires both grouping keys in both statements. Suites 61, 76 and 81 then passed 9/9 on the local timezone.

### Same-population comparison

[Paired observations](evidence/phase-2c-r2/paired.json) alternate call order on one synthetic PostgreSQL 18.3 cluster. All **33 timed pairs** and four warm-up pairs returned identical service responses, including counts, labels, per-currency amounts, complete page contents, dates and metadata. The service writes a new audit entry for each read, outside the response. These runs experienced higher contention than the earlier timing sample. Compare medians within a row. The change in the baseline from 7.30 to 19.82 seconds illustrates why the measured percentage should not be used as a production guarantee.

| Case | Pairs | Previous median, ms | Revised median, ms | Reduction |
|---|---:|---:|---:|---:|
| First 25 | 20 | 19823.71 | 425.07 | 97.86% |
| Conflicts | 5 | 16521.40 | 315.53 | 98.09% |
| Tenant | 5 | 17465.94 | 422.92 | 97.58% |
| Final page | 3 | 25379.94 | 434.79 | 98.29% |

The first attempt at the paired experiment mixed Prisma module instances from two builds and failed during parameter binding. The repeat loaded both unchanged service implementations against a single client runtime. Only successful measurements appear in the timing table. For reproduction, build the baseline and current service, use the current run's disposable benchmark copy and load the baseline service module alongside its current counterpart so both use the same Prisma runtime. Populate the 100,000 tier once. Alternate which implementation runs first on each pair and compare complete results before accepting a pair. Use the default size 25 and the full, conflict, R-tenant and last-page cases in the table.

### Regression detection

The [control results](evidence/phase-2c-r2/controls.json) cover 47 distinct server mutations, NC-68, NC-86, NC-103 and NC-121 through NC-164. NC-151 now targets the currency totals CTE in the shared statement. NC-162, NC-163 and NC-164 remove data grouping, omit summary filters and shift timestamps respectively. Each mutation was caught by a declared assertion. All four unmodified reruns passed. NC-157–160 ran twice, including after strengthening suite 81. Disposable copies were removed and the compiled tree hash stayed unchanged.

The browser check separately delayed a conflict response while resetting the filter. Removing the response sequence check from a disposable frontend copy made P2CBR-02 fail with the wrong rows, while the empty-state check still passed. The unmodified review passed all 14 checks. No frontend mutation is part of the delivered application.

## Verification record

The two original GitHub runs on the previous checkpoint both finished successfully, [push](https://github.com/palcertcom/tempworks_palcert/actions/runs/50503515264) and [pull request](https://github.com/palcertcom/tempworks_palcert/actions/runs/50503520558). They predate this optimization. [Local results](evidence/phase-2c-r2/validation.json) distinguish first attempts and retries.

- PostgreSQL 16.15 and 18.3 each executed 953 Profile A cases with 950 passes and the three existing BD09 observations. Both Profile B runs passed 98/98. All cases were accounted for. The final runs had zero failures, unexpected passes, expected failures, blocked cases, setup errors and infrastructure errors.
- Suite 80 on both versions retained 28 table fingerprints and 43 prior audit rows. Exactly 46 new audit events matched the ledger, including nine denials. The additional prior entries compared with checkpoint 108 reflect running the full suite instead of a subset.
- The first PostgreSQL 18.3 Profile A run had one setup error in P6-INAPP-OWNERSHIP-01. A reminder did not park on a document lock within 30 seconds while multiple jobs shared the worker. The complete rerun succeeded without changing code, timeout or expected behavior for that case. The cause was not conclusively isolated.
- This sandbox rejects Unix-domain sockets. Initial local legacy fixture startup therefore failed. The release-file integrity check also refused a temporary edit to a scratch test helper. The original harnesses were restored. The isolated PostgreSQL launcher disabled Unix sockets for temporary servers listening on 127.0.0.1. No cluster or host configuration was changed outside those disposable runs. Release checks ran in separate steps with the repository scripts intact. Browser acceptance used the local Chromium 158 and Playwright 1.63 combination from 108.
- The first PostgreSQL 18 browser role run saw no navigation links at the instant it sampled the HR sidebar. The employee edit and the expected denials had the correct responses. The [browser suite](../../backend/test/browser/phase7a-rbac-acceptance.mjs) now waits for a visible navigation link before checking the complete list. The 20 role checks then passed on each version with all access expectations intact. The evidence retains the initial 19/20 and the corrected run. The combined final total per version is 136 passing browser checks, counting the role suite once and including the separate 14 review checks.
- On each version, all 28 static checks, 22 legacy harnesses, migration checks on disposable clusters, 11 backup and recovery checks and private storage checks passed. Both type checks and builds passed. All isolated clusters were torn down. The browser runner ran separately from the other gate steps.
- The existing dependency policy still records 15 moderate and one high backend runtime alert. No project dependency or policy change was made.

### Reproduction and boundaries

Use the build and disposable loopback-only prerequisites in [108 §5](108-PHASE-2C-REPORT-COMPATIBILITY-AND-CUTOVER-READINESS.md#5-validation-and-reproduction). Use the repository release gate on fresh test-only checkouts with the two PostgreSQL toolchains. Include the separate browser runner with `--phases=2b` on each version. Use `node test/security/negative-controls.mjs --only=...` with the IDs recorded in the four batches. The [benchmark](../../backend/test/security/phase2c-benchmark.mjs) accepts `--synthetic-only`, optionally followed by `--plans-only` for sanitized plans or `--joins-only` for the join and writer exercise. Use a separate fresh checkout for each. The regular benchmark includes deep pages and three concurrent requests. No external URL or reusable fixture is needed.

Only the application-level financial review query changed in the running path. All other changes in this follow-up are test code or documentation. No existing database was accessed or altered. No schema, migration, permission, activation, routing, CI configuration or dependency edits were delivered. The inactive report engine was exercised directly. HTTP and browser traffic stayed on the default route. No real-data validation or live switch test is implied.

**Engineering verdict.** Phase 2C implementation and synthetic verification are complete for the tested scope. The CI history for the corresponding feature commit is tracked on draft PR #1.

Operational status remains **HOLD for separate owner approval**. Keep draft PR #1 unmerged. The existing default platform finance path remains global and audited. Before considering a future switch, verify representative data and distinct-owner distributions with authorization, decide the disabled catalog and currency-less cost policy, verify denial logging before service entry and follow the stop and recovery criteria in 108 §6.
