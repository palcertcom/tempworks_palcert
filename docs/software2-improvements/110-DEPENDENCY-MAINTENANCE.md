# 110 · Compatible dependency maintenance after Phase 2C

19 December 2026 · BD-14 · Draft PR #1 · **Operational HOLD**

[Decision §5.4](08-OPEN-BUSINESS-DECISIONS.md#54-phase-2c-engineering-acceptance-and-dependency-maintenance--19-december-2026) records engineering acceptance of [Phase 2C](109-PHASE-2C-FINANCIAL-REVIEW-VERIFICATION.md) at `fb13d62`. This maintenance pass keeps the report engine disabled. It changes no schema, migrations, grants, live data or deployment settings. The three existing BD-09 observations in 109 remain open.

## Audit results

Counts come from the locked trees and the npm registry on the review date. The full audit includes runtime. The two rows overlap. npm counts a parent affected through a dependency, so the number of affected packages can exceed the number of distinct advisories. [Sanitized comparison](evidence/bd14-2026-12-19.json) includes the advisory IDs and lockfile checksums.

| Scope | Affected packages before → after | Distinct advisories before → after | High packages before → after |
|---|---:|---:|---:|
| Backend runtime | 16 → 13 | 18 → 5 | 1 → 0 |
| Backend full | 27 → 16 | 25 → 8 | 2 → 0 |
| Frontend runtime and full, each | 0 → 0 | 0 → 0 | 0 → 0 |

Every remaining finding is moderate. The old manual Multer item was outside these totals. The [gate](../../backend/scripts/ci/dependency-audit.mjs) now rejects 1.x even if the registry overlooks its LTS prerelease. The [residual list](../../backend/scripts/ci/dependency-residuals.json) retains exactly eight open advisories. Returning findings, new advisories or increases in severity still fail the gate.

## Changes and compatibility

- Removed [adm-zip](https://github.com/advisories/GHSA-7q85-xj36-vmfc). The document exporter uses the already locked [JSZip 3.10.1](https://stuk.github.io/jszip/documentation/api_jszip/generate_async.html) as a direct dependency. It emits DEFLATE archives with no extra directory records. A type label that sanitizes to an empty string uses the Documents folder. The exporter retains its authorization checks and concurrency slot through compression and checks cancellation before returning. Archives still buffer in memory. Peak memory and latency at production scale have not been measured.
- Removed the direct [Multer 1.x](https://github.com/advisories/GHSA-4pg4-qvpc-4q3h) helper. Nest's existing 2.5.0 parser uses its [in-memory default](https://expressjs.com/en/resources/middleware/multer.html). Local options clear inherited disk settings. MIME and size checks stay in place.
- Application UUID v4 creation uses Node's randomUUID. The scheduler resolves uuid 11.1.1. Express's affected qs resolution uses 6.17.1, Ajv 8 resolves to 8.18.0. Webpack 5.104.1 and Inquirer 8.2.7 / 9.3.8 address build tooling including the [old tmp dependency](https://github.com/advisories/GHSA-ph9p-34f9-6g65). The old direct uuid and its types were removed.
- The recovery check verifies the permitted file's digest in addition to its count. The two additional document harnesses now use the seeded role ID, call the current storage interface and compare the exact synthetic archive bytes across concurrent tenants. They use different fictional users under the one-archive-per-user limit. The obsolete source check for pilot comments now checks shared access, authorized IDs and per-file reauthorization.

## Verification

- Node 22.24.0, npm 11.21.3. Clean backend installation, unchanged lockfile, `npm ls --all`, type check and Nest build passed. A second clean dependency resolution with npm 10.9.4 and lifecycle scripts disabled also passed.
- The pure suite passed 190 checks, including seven [archive and upload cases](../../backend/test/security/selftest/documents-bulk.selftest.mjs). The private-storage check passed 5/5 and the locator tests passed 10/10. Replaying the audit responses with a temporary lockfile rejected all three injected Multer 1.x entries (direct, nested and aliased). The real types-only package passed.
- The two additional download harnesses initially lacked their dedicated fixtures in the general dummy seed. With the fixtures loaded they exposed a missing role ID in test callers. The corrected harnesses passed 6/6 equivalence and 8/8 isolation checks on each of PostgreSQL 16 and 18. These were separate local runs. The regular 22 legacy harnesses are unchanged.
- To reproduce those extra checks, use only a fresh disposable loopback test cluster with the synthetic release fixture and canonical seed. Use the tenants, agencies and employees from the start of `phase2171-finance-seed.sql` and the four-document fixture `phase220-documents-seed.sql` under `backend/scripts/saas/phase2/__fixture__`. Run the backend npm scripts `saas:phase2-documents-download-equivalence` and `saas:phase2-documents-download-isolation` against independent fixture copies. The local wrapper discarded its clusters at exit.
- The release-gate runs for the new branch head are recorded separately in the PR. No production workload, real customer records or external notifications were used.

## Outstanding decisions

The runtime findings cover [Nest core](https://github.com/advisories/GHSA-36xv-jgw5-4q75), [file-type](https://github.com/advisories/GHSA-j47w-4g3g-c36v) (two advisories), [glob](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) and [uuid](https://github.com/advisories/GHSA-w5hq-g745-h8pq). Nest 10.4.22 pins file-type 20.4.1. ExcelJS 4.4.0 retains glob through archiver and uuid 8.3.2. The other three advisories concern glob and minimatch in CLI tooling. A coordinated Nest upgrade needs routing, request parsing, scheduler and authorization regression checks. ExcelJS and its archive stack need a separate compatibility review with spreadsheet read/write and exported report comparisons. No incompatible upgrade or residual risk was approved here.
