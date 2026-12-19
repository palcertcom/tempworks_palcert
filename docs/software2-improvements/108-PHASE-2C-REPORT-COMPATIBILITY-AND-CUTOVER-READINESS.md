# Phase 2C · Report compatibility and cutover readiness

19 December 2026 · Development checkpoint against `fb5ec7660d806db88d42031824d6b78aa0305063` · Draft PR #1

**Operational decision — HOLD, awaiting explicit product-owner approval.** Engineering has implemented the core grouping and review changes. Synthetic compatibility is supported for the cases below. Full release qualification remains open. No operational switch, deployment, data repair, schema edit, migration, role change or saved-report rewrite is part of this work.

## 1. Implementation and boundaries

The stored columns now reach [the inactive composer](../../backend/src/saas/reports/runtime/compose-sql.ts) with their shape intact. [Projection validation](../../backend/src/saas/reports/runtime/report-projection.ts) uses the existing RP-D3 shape, aggregate and ordering helpers. Registry identifiers and fixed functions form expressions, and values remain parameters. A missing active tenant is refused before composition. Neither the feature flag nor the route decision changed.

| Input | Output, count and order |
|---|---|
| Plain | Same joined rows, distinct primaryTotal, saved sort and row keys. The offset service still sends names. |
| One or more grouped fields | One row per tuple including NULL, with or without aggregates. The count uses all filtered groups. Saved grouped or aggregate sorts precede the complete key. No primaryTotal. |
| Only aggregates | One result even on empty input. COUNT(field) ignores NULL. Other functions preserve SQL NULL. No ORDER BY or primaryTotal. Later pages are empty. |
| Invalid | Controlled refusal of unknown selections, duplicate output keys, dual group and aggregate flags with a function, invalid grouped projections, unsupported functions, invalid known sort keys and unsafe currency combinations. |

An aggregate flag without a function still means a plain field under RP-D3. The adapter keeps the prior treatment of unknown saved sort fields and normalizes directions. Numeric fields support SUM and AVG. Boolean and UUID fields permit COUNT only. MIN and MAX also support compatible ordered fields. No implicit exchange rate or grouping. Monetary SUM, AVG, MIN and MAX require a grouped currency or an exact three-uppercase-letter currency equality filter. COUNT remains available on amounts. Finance and job ads expose currency. Maintenance costs do not, so their monetary summaries stay unavailable. A decision on the currency source is needed before expanding this rule.

The adapter retains the existing read-only repeatable-read snapshot, orphan query, ownership checks, agency restrictions, joins and filter translator. It converts aggregate bigint results to numbers only within the safe integer range and otherwise to exact strings. Existing decimal values go to the Phase 1 writers intact. The test uses the same decimal oracle for the two tenant populations.

## 2. Compatibility and access

The [matrix](evidence/phase-2c/compatibility.json) separates HTTP results from in-process tests. The 24 READY mappings each ran a plain projection, grouping and COUNT against the same fixture input. This is source coverage, not a guarantee for every combination of fields. The 25th source, direct document_types, stays DISABLED. Its two authorized lookup joins stay available. The current router selects only READY sources after a future switch. A disabled or absent mapping can therefore retain legacy routing. A direct adapter refusal does not establish that a future routed request will be refused.

| Fictional pattern | Result and evidence |
|---|---|
| R1 private applicants_documents | Creator-only access. Matched the expected 108 R and 21 O parents in scoped comparisons. C02, D01. |
| R2 private documents_with_type | EMPLOYEE filter and catalog join kept. 375 R and 11 O. C03, D01. |
| R3 private employees | Saved lastName order, stable keys and creator restriction. D01, D03, F02, suite 75. |
| R4 private employees_documents | Scoped comparison matched 44 R and 15 O parents. Partner HR sees six employees and nine permitted documents for the granted employee. Grouped COUNT matches the visible document list. C01, C05. |
| R5 shared employees | RUN shares and tenant switch checked. Stored foreign share confers no visibility. D02. |
| R6 private platform finance | Creator receives 68 cohort records in OFF mode, 104 including 36 background records. Other users cannot use the definition. Direct selected-tenant R returns 52. A02, A09–A11. |
| R7 tenant equivalent | Tenant R receives 52. Separate O equivalent receives two inferred records. Currency totals independently reconciled. A03–A05, B01–B04. |

The 14 conflicts are fictional. The independent review separates them from 52 matching and two inferred records. A tenant filter uses stored OR derived ownership and counts a match once. The additional unresolved fixture is separate. For attendance, the 152 missing-parent records and 870 hours remain outside normal groups and tenant totals. Tenant R receives 4,500 records and O receives 267. The authorized historical summary is separate.

HTTP and browser runs exercised the existing OFF route only. The composer and adapter were called in-process. The existing suite 75 service double stays local to that test. No runtime configuration was changed. Grouped direct results were passed to the Excel, Word and PDF writers. Assertions inspect ordered headings and monetary cells in Excel and Word and the PDF signature. They do not certify the PDF layout or a live safe download.

## 3. Financial review and audit

The existing role and permission gates remain an AND. The [page](../../src/app/pages/platform/PlatformFinancialReview.tsx) remounts its state on identity, authority or tenant change. It discards late results and clears old rows while loading. Successful API responses carry private, no-store. No review mutation or export was added.

| Outcome | Decision point | Platform finance events per attempt |
|---|---|---|
| 401 anonymous or expired session | JWT guard | Zero. No fabricated actor. |
| 403 permission, platform level or membership refusal | Existing authority and role guards | Zero before the review service. |
| 400 invalid classification, page or size | Authorized review parser | One best-effort DENIED event with a fixed reason, zero if logging fails. |
| 403 invalid tenant selection | Authorized review parser | One best-effort DENIED event, no raw tenant value. The original refusal survives a logging failure. |
| 404 private report hidden, or earlier 403 | Report access and source checks | Zero platform finance reads. |
| 503 audit failure | Awaited audit write before release | Zero successful read events, no financial rows, totals or file bytes released. |
| Successful review or global finance preview, run or export | Service after the read, before release | One awaited ALLOWED event. Normal tenant report reads write none to this ledger. |

Suite 80 reconciled 46 events in order, including nine denials. All 13 earlier ledger rows and all 28 fingerprinted tables remained unchanged during its preservation window. Setup, login, temporary fixture variations and teardown are separate. These counts apply only to that run.

**Correction to the access-log assumption in 107.** The active [I18nExceptionFilter](../../backend/src/common/i18n/i18n-exception.filter.ts) does not unconditionally log ordinary authorization refusals. The logging interceptor is not registered in the inspected bootstrap. External access-log retention was not verified. Security operations should decide between validated, redacted gateway logs and a separately reviewed, rate-limited mechanism for authenticated guard refusals. No anonymous writes, global hook or raw filter logging was added.

## 4. Scale and remaining work

See [measurements](evidence/phase-2c/benchmark.json) and [sanitized plans](evidence/phase-2c/plans.json). Fictional data, one sequential client, one warm-up, shared compute. Each report scenario used 20 timed calls at 68 and 10,000 records, each review scenario five. At 100,000 each used three timed calls. In that small sample the reported p95 is simply the maximum. Other isolated test jobs may contend for CPU and I/O. The review includes unrelated background fixtures.

| 100,000 records, median milliseconds | Default tenant report | Direct inactive implementation |
|---|---:|---:|
| First 25 | 1042.81 | 843.05 |
| Deep page | 1018.98 | 1192.30 |
| Totals by currency | 952.82 | 1027.94 |
| EUR-only sum | 542.87 | 587.96 |

The separate global review took **15,796 ms** for all records, **14,270 ms** for conflicts and **16,753 ms** with a tenant filter. These are synthetic observations, not a capacity forecast. At 10,000 rows the review issued four statements over the ownership calculation. Its per-tenant totals plan used 325,404 index-scan loops and took about 377 ms in one replay. The direct grouped path read the population twice for results and count. The EUR-only count plan needed no shared blocks.

**Release concern.** Reproduce the review latency under controlled load before considering activation. A future authorized comparison should evaluate computing the authorized classification once inside one read-only statement, using that result for pages and summaries, while retaining the audit boundary. Measure memory, spill and plan behavior under multiple concurrent users. No change to the active query strategy, database settings or indexes here.

## 5. Validation and reproduction

The reviewed and starting HEAD both equal `fb5ec76`. Earlier work remains in [107](107-PHASE-2B-REPORT-ACCESS-AND-PLATFORM-FINANCIAL-REVIEW.md). The diff covers the composer, adapter, review, six translations, tests, benchmark and documentation. No dependency, release gate, workflow, infrastructure, migration, database artifact, source readiness, permission, flag or routing edit. No pre-existing database access. Test setup replayed only the established fictional fixture. All temporary clusters for these checks were destroyed.

| Local evidence | Result |
|---|---|
| Original suites 75, 79 and 80, PostgreSQL 18.3 | 57/57, including the former grouped refusal. |
| [Final targeted 16.15](evidence/phase-2c/pg16.json) and [18.3](evidence/phase-2c/pg18.json) | 156/156 each, suites 28, 52, 60 and 73–81. All declared tests executed, no missing or duplicate IDs, no runner or setup errors. |
| [Profile A](evidence/phase-2c/profile-a.json), 16.15, UTC | 952 executed, 949 PASS and three pre-existing BD09 observations on document tenant mismatch, missing document tenant and workflow assignment mismatch. |
| [Profile B](evidence/phase-2c/profile-b.json), 16.15 | 98/98. The full profiles used the same application code before the final extra assertions in 75 and 79. Those assertions ran in both final targeted sets. |
| [Browser](evidence/phase-2c/browser.json), OFF | 12 existing and two new checks passed. [Empty screen, English mobile](screenshots/phase-2c/p2c-empty-en-mobile.png) and [stale response, Arabic](screenshots/phase-2c/p2c-stale-ar.png). |
| [Negative controls](evidence/phase-2c/controls.json) | Eight intended assertion failures, clean unmutated reruns and unchanged compiled artifact. NC-68 ran before the additional join and NULL assertions. |
| [Build and validation](evidence/phase-2c/validation.json) | Both type checks and builds passed. Node 22 runner self-tests 187 pure and 14 live passed. Static checks 28/28, SaaS checks 6/6, mutation body and private storage passed. Dependency check returned zero against recorded residuals. Backend runtime still has 15 moderate and one high alert. |

Both final targeted sets and both profiles had zero FAIL, XFAIL, XPASS, BLOCKED, setup errors and infrastructure errors. No declared case was skipped. Only Profile A had observations. The initial unchanged Profile A on Asia/Hebron had one failure in P7A-LEGACY-DEFERRAL-01. File 61 passed separately on UTC at baseline. This warrants timezone investigation. No date logic was changed. Two later test expectations incorrectly assumed unique licence labels and omitted the serial column in exports. Corrected them to compare actual grouped counts and the proper currency and amount positions. The validation file records these attempts and the runtime and browser substitutions.

**Changed expectations.** RP-D6 in suite 75 now checks grouped results instead of blanket refusal. P2A-B02 in 79 compares scoped totals and direct writer outputs. The unsupported code remains for ambiguous money. NC-68 now flattens columns to detect raw rows. NC-86 follows the moved selection check and NC-103 follows plain row serialization. NC-157 through NC-161 exercise full counts, empty input, currency separation, tie breaks and missing denial events. NC-121 through NC-156 still match their compiled edit sites. Their dynamic reruns remain outstanding.

**Reproduction.** Use a fresh disposable checkout per run, the repository's existing build prerequisites, Node 22, UTC and one matching local PostgreSQL toolchain. Use the isolated loopback fixture only, with no inherited database or activation settings. From the built backend run `node test/security/run.mjs` or append `--profile=B`. The targeted sets used a scratch copy of the runner with the profile manifest filtered by the suite numbers above. Run `node test/browser/run-acceptance.mjs <output-dir> --phases=2b` for all 14 or select `--phases=2c` for the two new checks. Use `node test/security/negative-controls.mjs --only=NC-68,NC-86,NC-103,NC-157,NC-158,NC-159,NC-160,NC-161` for the selected mutations. The [opt-in benchmark](../../backend/test/security/phase2c-benchmark.mjs) requires an unused fixture directory. Run `node test/security/phase2c-benchmark.mjs --synthetic-only` and repeat in another fresh checkout with `--plans-only`. Use the fixture's guarded teardown for test instances after each run.

**Outstanding verification.** The complete local release gate on both versions, including dedicated migration and legacy checks, wider browser set and restore drill, was not run end to end. Other open work includes full share-tier and revocation combinations, grouped export limits and PDF fidelity, concurrent writer and stale-state mutation coverage, high-volume one-to-many joins, bounded export timings and concurrent load. Live safe HTTP, browser, downloads and disabled-source routing after activation are untested by design. Remote checks must be matched to the pushed SHA before use.

## 6. Proposed operational review and rollback

No step below is authorized by these results.

1. **Product owner and Security** decide how to handle disabled catalogs, maintenance currency, missing context and guard-level denials. Confirm the source inventory, role matrix, saved-definition coverage and an approved performance budget. Engineering should clear the outstanding checks above and investigate latency before a release decision.
2. **Finance and the data owner** require separate approval for any real-data assessment. Use the independent, read-only review to reconcile stored and derived owners against authoritative records by currency. Keep conflicts and unresolved cases outside tenant totals. Record a restricted exception register, responsible reviewer, rationale, outstanding cases and signed reconciliation. The real count is unknown. Any corrective action needs separate approval.
3. **QA and Security** require independent staging permission. Validate a representative approved inventory, source grants, private and shared definitions, orphans, totals, pages, exports and ledger continuity. Separately authorized staging activation must prove that ordinary platform finance preview, run and downloads cannot return another tenant's rows. Confirm missing context is refused, the independent review remains restricted and audit failure releases no results. Include disabled and missing mappings in the routing review.
4. **Release owner** obtains separate decisions for merge, deployment and activation. Record the exact candidate and last reviewed compatible application build, approvals, exposure window, rollback authority and monitoring owners. Verify one authorized cohort before any expansion. Monitor by source and operation using redacted counts, denied access, error rates, audit delivery, currency reconciliation, missing reports, export checks and latency.
5. **Stop expansion immediately** for any cross-tenant disclosure, unexpected global path, unaccounted read, missing report, wrong amount or export, authorization regression or breach of the agreed performance budget. Restrict affected access and preserve evidence. Escalate to the owner, Security and Finance.
6. **Application-only rollback proposal.** Under separate authority, restore the last reviewed build retaining 2B protections or reverse the future switch if that is the approved recovery path. The development reference is `fb5ec76`. No deployed build was verified here. Do not select `1a0280f`. OFF restores the legacy audited, unscoped platform finance path and its exposure risk. Keep access restricted until accepted. Recheck sharing, agency and document access, review authority, scoped results, exports, fail-closed audit and ledger continuity before resuming. Preserve all audit entries. No database rollback or rewriting of definitions.

**Verdicts.** Engineering is partially complete. Synthetic compatibility passed for the measured cases. Operational readiness remains **HOLD — awaiting explicit product-owner approval**.
