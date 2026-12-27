# 112 · Verification of review findings REV-01 … REV-07

20 December 2026 · Draft PR #1 · Base `cb0e39a` (tree `f9a90f7`) · **Operational HOLD**

This document describes the tests and documentation added to verify the independent review of `fb5ec76…cb0e39a`. It records methods, test names and decisions that remain open. Run results, hashes and logs are kept outside the repository, with the verification report. Nothing here changes application code, configuration, dependencies, lockfiles, the schema, migrations, permissions or CI. `TENANT_SAFE_REPORTS_ENABLED` stays absent in every test environment. HTTP and browser tests use the default path. BD-09, doc 08 §5.2, the JWT policy and the API contract are unchanged.

| Finding | Scope in this change | Where |
|---|---|---|
| REV-01 | Evidence matrix A/B × PostgreSQL 16.15 / 18.3 (not in the repository) | Verification report |
| REV-02 | Durable tests for every out-of-range forced version | `selftest/dependency-overrides.selftest.mjs` |
| REV-03 | Documentation only | §6 |
| REV-04 | Independent date and order reference, non-UTC run, control NC-168 | test 80 (`P2B-B01`, `P2B-B06`) |
| REV-05 | Browser test and documentation; no UI, server or audit change | `P2CBR-03-STALE-DELAY-SIDES`, §4 |
| REV-06 | Contract test and documentation; no rename | test 81 (`P2C-05`), §5 |
| REV-07 | Real-bootstrap HTTP test, controls NC-165…167, cron and audit replay | test 82, `selftest/nest11-cron.selftest.mjs`, `selftest/dependency-audit-replay.selftest.mjs` |

## 1 · REV-02: forced versions outside their declared range

The inventory is computed from `backend/package-lock.json` with nearest-`node_modules` resolution, including development, optional and peer relations. The root (frontend) workspace has none. The self-test fails if the set changes in either direction.

| Parent | Dependency | Declared | Resolved | Since | Used by the application through |
|---|---|---|---|---|---|
| `@nestjs/cli` 11.0.24 (build) | glob | 13.0.6 | 14.0.9 | `cb0e39a` | `lib/compiler/assets-manager.js`: copies `common/i18n/locales/**/*.json` (12 catalogs) |
| `@nestjs/swagger` 11.4.8 | js-yaml | 5.5.0 | 4.3.2 | global override from `8637c15`; a major **downgrade** since the Swagger 11.4.8 upgrade in `cb0e39a` | `GET /api/docs-yaml`: `dump(document, { skipInvalid, noRefs })` |
| `@prisma/config` 7.10.1 | effect | 3.20.0 | 3.22.6 | before `fb5ec76` | `loadConfigFromFile` (Prisma CLI) |
| `archiver-utils` 2.1.0 (via archiver) | glob | ^7.1.4 | 14.0.9 | `cb0e39a` | loaded by `file.js` at require time; archiver uses `normalizeInputSource`, `sanitizePath`, `trailingSlashIt`, `dateify`, `defaults`, `isStream`, `lazyReadStream`. `file.expand` is not called by archiver or zip-stream |
| `archiver-utils` 3.0.4 (via zip-stream) | glob | ^7.2.3 | 14.0.9 | `cb0e39a` | as above |
| `exceljs` 4.4.0 | unzipper | ^0.10.11 | 0.12.5 | `81878e7` | `stream/xlsx/workbook-reader.js` only (the application does not use the streaming reader) |
| `exceljs` 4.4.0 | uuid | ^8.3.0 | 11.1.1 | override moved from `@nestjs/schedule` (`62c5842`) to `exceljs` (`cb0e39a`) | `cf-rule-ext-xform.js` (`v4()` ids of conditional-format extensions) |

The self-test covers each relation:

- **glob 14 under both archive helpers**: `file.expand` and `file.expandMapping` on a temporary tree. The tree holds patterns, dot files, exclusions, `isFile`/`isDirectory` filters, nested directories, an Arabic file name, an empty directory, an empty match and no pattern. It also checks `sanitizePath`, `trailingSlashIt` and `dateify`. glob 14 returns matches unsorted; glob 7 sorted them. The test compares sets, and no application path depends on the order.
- **ExcelJS with uuid 11 and unzipper 0.12**: an XLSX round trip with an RTL sheet, Arabic labels, amounts with a number format, a `SUM` formula with a cached result and two data-bar rules (two distinct v4 ids). It verifies the CRC of every ZIP entry, then reads the file back with `xlsx.load` and with the streaming `WorkbookReader`. Each dependency is asserted to load from the ExcelJS consumer path.
- **CLI glob 14**: the asset pattern of `nest-cli.json` matches the 12 source catalogs. `dist/common/i18n/locales` and `dist/src/common/i18n/locales` equal the sources value by value.
- **Swagger js-yaml 4.3.2**: the Swagger dump options on a document with Arabic text, quotes, repeated references, numbers, multi-line text and a function value. There are no anchors, and `load` returns the JSON round trip. Test 82 (`REV07-04`) checks the same thing on the running application's `/api/docs-json` and `/api/docs-yaml`.
- **Prisma config with effect 3.22.6**: `loadConfigFromFile` loads `prisma.config.ts` without error.

Cross-reading a workbook written with the previous dependency set needs a second installation. It was done once in the verification run, not in the repository. Upstream ExcelJS 4.4.0 used its declared uuid 8.3.2 and unzipper 0.10.14. Each side wrote 500 fictional Arabic-labelled rows plus a header and a total row. Each side read both files in memory and streaming. All four directions gave identical cells, formulas with cached results, `#,##0.00`, RTL and both conditional-format rules (`dataBar`, `cellIs`). `npm audit` is a separate gate (§2.6) and says nothing about API compatibility.

**Open decision.** js-yaml 4.3.2 under a parent that declares exactly 5.5.0 is a major downgrade on a public, unauthenticated route. The tests show no difference for the generated document. Keeping, removing or scoping the global override is a dependency decision and is not made here.

## 2 · REV-07: Nest 11 / Express 5 request handling

### 2.1 Method

Test 82 starts a second instance of the compiled server on the suite fixture through `test/security/lib/rev07-probe.cjs`. The probe wraps the four `SaasDiagnosticsController` route handlers and `TenantContextMiddleware.use`, copying Nest's route metadata onto the wrappers. It then loads the unchanged `dist/src/main.js`. The bootstrap, global prefix, query parser setting, guards, filters and interceptors are the production ones. The test does not set the query parser. Every request carries a unique `x-request-id`. The middleware puts that id into the request context, and the handler log reads it back from there, so the log shows which handler ran and how often the middleware ran.

| Test | Checks |
|---|---|
| `REV07-01-NAMED-ROUTES-BEFORE-WILDCARD` | Authenticated `GET context / flags / tenant-resolution` reach the named handler, not the `@All('{*path}')` fallback. Nested unknown paths, the base with a trailing slash and `POST/PUT/PATCH/DELETE` reach only the fallback. Every blocked answer is 404 with the error envelope only. Anonymous requests get 401 before any handler. The base without a trailing slash is 404 from the router. |
| `REV07-02-TENANT-MIDDLEWARE-ONCE` | The middleware runs once per prefixed request (prefix root, nested, unknown, query and diagnostics paths, several methods), with no outer context and its own request id. It does not run outside the prefix (`/api/docs-json`, `/uploads/…`). With 40 concurrent requests, every handler sees its own context. |
| `REV07-03-EXTENDED-QUERY-PARSER` | `req.query` of the running application for simple, repeated, `[]`, indexed and nested keys, empty values, `+` / `%20` / `%2B` / `%26` / `%3D`, and Arabic keys and values, against hand-written expectations. A `__proto__` key does not reach the parsed object. |
| `REV07-04-SWAGGER-YAML-ROUNDTRIP` | The served YAML parses back to the served JSON, with no anchors. |

Doc 111 reports seven query cases compared with the baseline adapter, but does not name them. They cannot be reproduced exactly. Test 82 uses its own nine cases plus `__proto__`.

### 2.2 Controls (separate from the 47)

Each control mutates a disposable copy of the build and must be caught by an assertion. The unmutated rerun must be green.

| Control | Mutation | Caught by |
|---|---|---|
| NC-165 | `app.set('query parser', 'extended')` removed from `main.js` | `REV07-03` |
| NC-166 | Wildcard handler registered first (an earlier duplicate method definition moves it to the front of the prototype) | `REV07-01` |
| NC-167 | Tenant middleware bound to a path no request uses | `REV07-02` |
| NC-168 | Review dates shifted by the process time-zone offset (zero under `TZ=UTC`) | `P2B-B06` (non-UTC part) |

They are not part of NC-68, NC-86, NC-103 and NC-121 … NC-164, and are run with an explicit `--only` list of their own.

### 2.3 Observations (no change made)

- The controller declares `@Controller('api/v1/saas/diagnostics')`, and `main.ts` adds the global prefix `api/v1` without an exclusion. The handlers are therefore mounted at **`/api/v1/api/v1/saas/diagnostics/…`**. The path in the controller comment and in `diagnostics-probe.ts` (`/api/v1/saas/diagnostics/…`) is answered by the router with 404, and no handler runs. With diagnostics disabled, both are 404, so production behaviour is unaffected. If staging ever enables diagnostics, the documented path would not work. Correcting the route is an application change and needs a separate decision.
- Disabled diagnostics answer 404 to authenticated callers, including unexpected methods, as doc 111 says. Anonymous callers get 401 from the global guard first. Neither answer leaks anything.

### 2.4 Cron (review without running jobs)

`selftest/nest11-cron.selftest.mjs` reads the `@Cron` metadata of the five decorated jobs from the compiled providers (compliance alerts, storage purge, birthday notifications, contract status, backup staleness). It checks expression, name and time zone. It computes the next two run times with the `cron` 4.4.0 used by `@nestjs/schedule`, through a `CronJob` that is never started, against hand-computed instants around the Europe/Bratislava DST change. Runtime-built schedules (the digest, `BACKUP_SCHEDULE_CRON` / `_TZ`) are covered by the same computation, including the DST gap, invalid expressions and an invalid time zone. No job runs, and no mail, message or storage call is made.

### 2.5 Request context and multipart

Covered by test 82 (above) and by the existing `documents-bulk.selftest.mjs`.

### 2.6 Dependency audit replay

Doc 111 reports an offline replay with nine controls, but no replay was committed. `selftest/dependency-audit-replay.selftest.mjs` runs the **unchanged** gate script in a temporary copy, with a synthetic lockfile and a stub `npm` first on `PATH`. It covers a clean snapshot (accepted) and nine rejections:

- a prior finding
- a finding without an advisory URL
- invalid JSON
- incomplete metadata
- an unexpected exit code
- inconsistent counts
- Multer 1.x at the top level, nested, and behind an npm alias

It also checks that the exception register stays empty. Nothing is installed and nothing leaves the machine.

## 3 · REV-04: date precision and order (test 80)

- **`P2B-B01` `ORDER_AND_UTC`.** The reference no longer reuses the production expression `EXTRACT(EPOCH …) * 1000`:
  - Synthetic records use the fixture's fixed dates, 2041-01-01T09:00:00.000Z plus *n* days, restated in the test.
  - Every other active record uses PostgreSQL's text form of the stored value: `to_char` of a `timestamp without time zone`, asserted, which no session time zone affects.
  - The test computes (date DESC, id ASC) itself from fixed-width ISO strings and lower-case UUIDs, with the UUID format asserted so JavaScript and database order agree.
  - A failure names the first differing position.
- **`P2B-B06-ORDER-UTC-INDEPENDENT`** (new). It inserts nine temporary records cloned from a synthetic tenant-R record and removes them afterwards:
  - millisecond neighbours (…30.122 / .123 / .124)
  - three equal timestamps, inserted in non-id order
  - end-of-day and midnight instants
  - one timestamp equal to the first synthetic record's date
  - one record before every synthetic date

  The design checks itself: the tie group straddles the page-size-2 and page-size-4 boundaries. The tenant scope is walked with page sizes 2, 3, 4, 7 and 100, and the platform scope (with every other record) with size 7. All pages are compared with the independent reference.
- **Non-UTC run.** The same test sets the fixture database's time zone for new sessions to `Pacific/Chatham` (temporary, reset afterwards, verified on a new connection). It starts a second server with `TZ=America/St_Johns`, verified from the process environment, and repeats the walk. The second server runs `DIST_DIR`, the build under test, so a negative control's mutated copy is what it serves. The first NC-168 run left this out: the second server started the authoritative build, and the control was not caught. NC-168 shows that this part detects a drift a UTC-only run cannot see.
- NC-164 is kept unchanged. NC-168 is separate.

## 4 · REV-05: superseded review requests

### 4.1 What the page does

`PlatformFinancialReview.tsx` numbers each list request (`seq`). A response is applied only if its number is still current. An identity, tenant, platform-level or permission change remounts the view (`key={identityKey}`), and unmounting advances the number.

### 4.2 Limits

- `seq` only discards late answers. A superseded request is **not cancelled**: it still reaches the server, is processed, writes its `PLATFORM_FINANCIAL_REVIEW_READ` audit entry and transfers its rows.
- The audit trail therefore records reads whose results no user saw. This is accurate for the server, which did release the data to the browser, but it is not a record of what was displayed.
- `seq` protects only the state it guards (`data`, `loading`, `error`, `denied`). Any future state written outside those checks would be exposed to the same race.

### 4.3 Test

`P2CBR-03-STALE-DELAY-SIDES` (Phase 2B suite, selected by the 2C runner). P2CBR-02 is kept. The test covers three scenarios:

1. **Delay before the server.** The conflict-only request is held in the browser before it is sent. A reset shows the first page of all records. No audit entry exists until the request is released. After release, exactly one entry is written and the late answer changes nothing: the rows, the class counts and the per-currency totals are identical.
2. **Delay after the server.** The request is sent and processed (its audit entry already exists), and the answer is held. The result is the same.
3. **Identity change.** A processed answer is held while the user signs out and Finance (no platform authority) signs in. The released answer shows nothing: the page is denied, has no rows, no amounts in the page and nothing in browser storage.

Browser `request` / `requestfinished` / `requestfailed` events are counted per class filter and compared with the new synthetic audit rows. In scenarios 1 and 2 every started request settles, and none is cancelled by the page. In scenario 3 the test waits until the server has answered before it reads the audit, then signs out. It does not assert how the held request settles. In the verification run, that request belonged to the document replaced at sign-out. After release it neither finished nor failed in the browser, and no page received it. Its audit entry (`ALLOWED`, the previous user) remains. No audit row is deleted.

The audit counts say only what reached the server. They do not show whether the server's work stopped, and the test draws no such conclusion.

### 4.4 Option, not implemented

An `AbortController` per request, aborted when `seq` advances or the view unmounts, would stop the browser from waiting and reading the body. It would **not** reliably stop the server: Express does not cancel a running handler when the client disconnects. A request that reaches the server would still be processed and audited, and only a request aborted before it is sent would avoid the audit entry. Abort errors would have to be kept out of the error state. Changing the UI, the server or the audit policy needs a separate decision.

## 5 · REV-06: `REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED`

### 5.1 Meaning

Before Phase 2C, the safe runtime refused every grouped report with this code (RP-D6 (a), docs 104 and 106). Since Phase 2C, grouping works, and the code is raised in one place only: `report-projection.ts`, when an amount (a money column of `MONETARY_REPORT_COLUMNS`; COUNT excepted) would be aggregated without a single-currency scope. A scope is a group on `currency`, or a filter `currency = <three capital letters>`. An `IN` list, even with one value, or a lower-case code is not a scope.

The consumers are:

- the frontend localizer (`src/i18n/apiError.ts`, key `errors.report.TENANT_SAFE_GROUPING_UNSUPPORTED`), whose six translations already describe the currency rule;
- tests 79 (`NO_MIXED_TOTAL`) and 81 (`P2C-04`);
- docs 104 and 106, which describe the old meaning.

No frontend logic branches on the code. The runtime is reachable only with the report engine flag, which stays off.

### 5.2 Test

`P2C-05-CURRENCY-SCOPE-CONTRACT` (test 81, composer called directly, flags unchanged) checks four things:

- Supported grouping and currency-scoped aggregates compose and run.
- Every unscoped amount aggregate is refused with 400 and exactly this code, with no params. That covers SUM, AVG, MIN and MAX, a group on another field, a one-value `IN` list and a lower-case currency.
- All six catalogs translate the code.
- With two temporary records in other currencies (fixed amounts, removed afterwards), the grouped sums equal the per-currency sums of the plain rows and never mix currencies, and a one-currency filter sums only that currency.

### 5.3 Proposed name and compatibility plan (not applied)

- **Proposed code:** `REPORT.CURRENCY_SCOPE_REQUIRED`.
- **Plan:**
  1. Add the new translation key to all six catalogs, keeping the old key.
  2. Emit the new code with a `legacyCode: 'REPORT.TENANT_SAFE_GROUPING_UNSUPPORTED'` field, or keep emitting the old code behind the same refusal for one release, so existing clients still localize it.
  3. Update tests 79, 81 and P2C-05 to accept exactly the agreed pair during the transition.
  4. Remove the old code and key only after a release in which no client depends on it.
  5. Correct docs 104 and 106.
- **Transition tests:** the old and new codes both localize in six languages; the refusal carries exactly the agreed code(s); no other path emits either code. The rename changes the API contract and needs a decision.

## 6 · REV-03: unitless JWT durations (documentation only)

`auth-config.ts` accepts `JWT_ACCESS_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN` matching `^[1-9]\d*(ms|s|m|h|d)?$` and passes the **string** to `jsonwebtoken`. A string without a unit is read as milliseconds, so `'3600'` means 3.6 seconds, not one hour. The defaults (`15m`, `7d`) are unaffected. The behaviour predates the Nest 11 change, and `dependency-compatibility.selftest.mjs` pins it.

| Option | Effect | Impact |
|---|---|---|
| Keep (current) | Unitless values are milliseconds | A deployment that sets `3600` gets 3.6 s tokens: constant re-login, no security loss |
| Reject unitless values at start-up | `3600` stops the server with a configuration error | Safest and explicit. A running deployment with a unitless value would no longer start, so it needs a release note and a configuration check before rollout |
| Warn at start-up | Start continues, and a warning names the variable and its millisecond meaning | No outage, but the wrong lifetime stays until someone reads the log |
| Interpret unitless values as seconds | `3600` becomes one hour | Changes the meaning of existing configurations silently; not recommended |

The choice is a JWT policy decision and is left open.

## 7 · Running the tests

```bash
cd backend
node test/security/run.mjs --selftests-only
node test/security/run.mjs
node test/browser/run-acceptance.mjs <out-dir> --phases=2b,2c
node test/security/negative-controls.mjs --only=NC-165,NC-166,NC-167,NC-168 --out=<file>
```

`test/security/phase2c-benchmark.mjs --synthetic-only` now also counts audit entries per measurement. Every review call, including each of the three parallel calls, must have written exactly one entry, and the tenant-scoped report calls none. A mismatch fails the run. Timings, queries and indexes are unchanged.

The first command runs the pure self-tests, including the three new ones. The second runs the full suite with tests 80, 81 and 82. The third runs the browser suites (`P2CBR-01` … `P2CBR-03`). The fourth runs the four new controls, separate from the 47.
