# 111 · Nest 11 upgrade and verification

20 December 2026 · BD-14 · Draft PR #1 · **Operational HOLD**

The owner approved the next dependency maintenance step after [110](110-DEPENDENCY-MAINTENANCE.md), including the major Nest upgrade. The base is `62c5842`. The report-engine switch stays off. Schema, migrations, permissions, existing databases, main and deployment are outside scope.

## Audit evidence

[Lockfile hashes, resolved versions and advisory IDs](evidence/bd14-2026-12-20.json) come from npm audit for the baseline and updated dependency trees. The full view includes the runtime view. npm lists packages affected through dependencies, so an advisory can contribute multiple packages to the totals.

| Scope | Affected packages before → after | Distinct advisories before → after |
|---|---:|---:|
| Backend runtime | 13 → 0 | 5 → 0 |
| Backend full | 16 → 0 | 8 → 0 |
| Frontend runtime | 0 → 0 | 0 → 0 |
| Frontend full | 0 → 0 | 0 → 0 |

The [audit gate](../../backend/scripts/ci/dependency-audit.mjs) now fails on any reported package, even without an advisory URL. The [exception register](../../backend/scripts/ci/dependency-residuals.json) is empty. An invalid, incomplete or inconsistent audit fails the run. The manual guard still rejects Multer 1.x in the lockfile. A clean registry snapshot describes known npm findings on the review date. It cannot establish complete application security.

## Runtime and tooling changes

- Nest common, core, Express adapter and testing move together to 11.2.14. Express is a direct dependency at the adapter's version, 5.2.1. Config, Swagger, JWT, Passport, scheduling, throttling, CLI, schematics and relevant types use compatible lines. The old platform-specific overrides were retired. See the [Nest migration guide](https://docs.nestjs.com/migration-guide), [Express migration guide](https://expressjs.com/en/guide/migrating-5.html), [Nest advisory](https://github.com/advisories/GHSA-36xv-jgw5-4q75) and [file-type advisory](https://github.com/advisories/GHSA-j47w-4g3g-c36v).
- The server explicitly retains extended query parsing. Named wildcard paths include the root. The diagnostics fallback follows the named routes and applies their staging guard. Disabled diagnostics return 404, including unexpected methods. No public endpoint was added.
- The first compile flagged the narrower JWT duration type. The original validation pattern now narrows the type without changing accepted values, defaults or duration units. The first multipart test also failed because Nest 11 ignores undefined options when merging storage defaults. The upload helper explicitly selects memory storage from Multer 2.5.0. The test uses the Nest observable response contract and retains the checks for unintended storage, MIME and file size.
- ExcelJS stays at 4.4.0. Its UUID dependency uses 11.1.1. The CLI and the two archive helper paths resolve glob 14.0.9. These targeted overrides cross upstream version ranges. Recheck the archive and spreadsheet cases before changing them. A stale nested glob 7 resolution failed the first dependency-tree check and was removed during lockfile regeneration. See [glob](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) and [uuid](https://github.com/advisories/GHSA-w5hq-g745-h8pq).

## Verification

- Clean Node 22.24.0 installation and tree validation with npm 11.21.3. Clean npm 10.9.4 installation and production-only dependency check. The lockfile stayed unchanged. Type checking, Nest build, storage and request-body checks passed. The 12 compiled language catalogs matched their source JSON values.
- The new [dependency checks](../../backend/test/security/selftest/dependency-compatibility.selftest.mjs) cover expiration strings, disabled diagnostics, both glob consumers and a spreadsheet round trip. The [multipart test](../../backend/test/security/selftest/documents-bulk.selftest.mjs) verifies in-memory handling when a conflicting module storage engine is present.
- Local checks compared seven query cases with the baseline Express adapter, exercised the tenant middleware once per request on six loopback requests, and matched five cron expressions, time zones and next execution times without running scheduled jobs.
- Baseline and candidate each read a workbook written by the other with 500 fictional Arabic-labeled records, monetary values, formulas, number formats, a right-to-left view and conditional formatting.
- Offline audit replay accepted a clean snapshot and rejected nine controls covering prior findings, missing advisory URL, invalid JSON, incomplete metadata, unexpected failure, inconsistent counts and three forms of the retired Multer dependency.
- The PR records final test runs against its exact commit. The local security suites use isolated disposable PostgreSQL fixtures. BD-09 observations remain tracked separately. No live integration, infrastructure or release approval is implied.
