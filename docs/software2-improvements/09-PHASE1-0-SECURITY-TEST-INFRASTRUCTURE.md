# 09 — Phase 1.0: Production-Mode Security Test Infrastructure

| Item | Value |
|---|---|
| Authorization | Independent review "Phase 0 – CONDITIONAL GO": **Phase 1.0 only** |
| Baseline (application code) | `63527e88f8b4b93c02cddeb78912b69be2028526` — no application file is changed by Phase 1.0 |
| Branch | `claude/tempworks-software2-improvements` (draft PR #1, not merged) |
| New files | `backend/test/security/**` (test code and fixture scripts only), docs `09`–`12` |
| New dependencies | **None.** Uses Node 22 built-ins (`node:test`, `node:http`, `node:zlib`) and packages already in `backend/package.json` (`pg`, `@prisma/client`, `@prisma/adapter-pg`, `bcryptjs`, `jsonwebtoken`). `package.json` is not modified. |
| Environment | Disposable local PostgreSQL 16 cluster in the session container; synthetic data only; no production access, credentials or data |

This document describes **how** the baseline is produced. The results are in `10`, the dependency triage in `11` and the role/tenant matrix in `12`.

## 0. Phase 1.0-R changes (independent review REV-009 … REV-014)

Phase 1.0-R replaced parts of the infrastructure described below. Where a later section disagrees with this one, **this section is authoritative**; full rationale and evidence are in `13`.

| Area | Phase 1.0 | Phase 1.0-R |
|---|---|---|
| Database server | Shared local cluster, administered through a `psql` command prefix (`SECFIX_ADMIN_PSQL`) | **Dedicated, disposable instance** created by `initdb` in `.work/pg/data` for every build: `listen_addresses = '127.0.0.1'`, port 54329, no Unix socket, `pg_hba` = one `host … 127.0.0.1/32 scram-sha-256` line, generated admin role `secfix_admin`. Identity (system id, data dir, port, token) recorded and verified on **every** admin connection (`lib/pg-instance.mjs`). The prefix/override hooks were removed. |
| Destructive operations | By approved name | Only on databases carrying this instance's marker comment **and** marker-table token; the fixture role is only altered if marked; superuser roles never; inherited `PG*` variables scrubbed; exclusive lock (`lib/lock.mjs`) against concurrent builds/runs |
| Network | Egress guard in the server | Guard in server, tests and self-tests: non-loopback TCP/UDP/DNS blocked, `listen()` forced to 127.0.0.1; server sockets verified from `/proc`; child environments allow-listed and re-validated (`assertSafeChildEnv`) |
| Fixture integrity | Every folder migration recorded as applied | Failed migrations recorded only with verified postconditions; areas qualified or blocked; status `ok` / `qualified` / `degraded` / `failed` (`fixture/postconditions.mjs`, `15`) |
| Outcomes | PASS / XFAIL / FAIL / XPASS / SETUP_ERROR / OBSERVED | adds **INFRA_ERROR** (5xx, 429, malformed, network) and **BLOCKED** (area blocked by the fixture); XFAIL only for a matching `SecurityViolation` (`lib/classify.mjs`, `13` §3) |
| Expectations | `sec`, `reason`, `basis`, `added` | adds `invariant`, `signature`, `evidence`; 79 entries (`expectations.mjs`) |
| Runner | Exit code from outcome counts only | Manifest (`manifest.mjs`, 175 ids) reconciled by id; node exit/signal/timeout honoured; cleanup in `finally` and on signals; self-tests run first (`lib/reconcile.mjs`, `lib/run-node-tests.mjs`, `13` §7) |
| Self-tests | 3 `GUARD-*` tests in the suite | `selftest/classify`, `selftest/runner`, `selftest/db-safety` (pure + LIVE) plus 5 `GUARD-*` tests in the suite |
| Tests | 142 in 8 files | **175 in 10 files** (adds `07-workflow-approvals-legacy`, `08-coverage-gaps`) |

**Runner sequence (`run.mjs`):** lock → environment checks → manifest check → pure self-tests → fixture build (child inherits the lock) → fixture status → database identity → LIVE database-safety self-tests → server start (loopback asserted) → `node --test` (own process group, timeout) → post-run qualification checks → reconciliation → evidence → cleanup. Exit codes: `0` all checks passed and every outcome is PASS, XFAIL or OBSERVED; `1` otherwise; `2` a safety guard refused.

**Requirement:** when run as root, the instance runs as the `postgres` OS user, which must be able to traverse the checkout's parent directories. Otherwise the build refuses (exit 2) and names the first inaccessible directory. Directory permissions outside the fixture are never changed.

## 1. What Phase 1.0 adds

| Path | Purpose |
|---|---|
| `backend/test/security/lib/safety.mjs` | Fail-closed database guard (§3) |
| `backend/test/security/lib/paths.mjs` | Paths, generated test-only credentials, deterministic ids, evidence sanitiser |
| `backend/test/security/lib/egress-guard.cjs` | Preloaded into the server; blocks every non-loopback outbound connection and logs the attempt |
| `backend/test/security/lib/server.mjs` | Starts the **compiled production entry point** `dist/src/main.js` in production mode (§4) |
| `backend/test/security/lib/http.mjs` | Dependency-free HTTP client; login helpers; request trace |
| `backend/test/security/lib/harness.mjs` | Outcome accounting on top of `node:test` (§5) |
| `backend/test/security/lib/db.mjs` | Guarded DB access for post-conditions and documented fixture steps |
| `backend/test/security/lib/zip.mjs` | Minimal ZIP reader to inspect bulk-download archives |
| `backend/test/security/fixture/build.mjs` | Builds the fixture: Modes A, B and C (§2) |
| `backend/test/security/fixture/seed-security.mjs` | Deterministic two-tenant security seed (§2.3) |
| `backend/test/security/expectations.mjs` | Declared expected failures, each tied to a SEC id (§5) |
| `backend/test/security/tests/*.test.mjs` | 142 tests in 8 files (§6); **175 in 10 files after Phase 1.0-R** |
| `backend/test/security/run.mjs` | One-command runner: rebuild fixture → start server → run suite → aggregate evidence |
| `backend/test/security/.gitignore` | Keeps `.work/` (generated credentials, logs, evidence) out of git |

## 2. Fixture construction (REV-001)

Phase 0 (`07` §1, E-4) built its fixture with `prisma db push`. That is **schema creation, not validation of the production migration path**. Phase 1.0 separates the two explicitly and runs three independent databases, each owned by the dedicated role `tw_secfix` (NOSUPERUSER, NOCREATEDB, NOCREATEROLE, freshly generated password):

| Mode | Database | What it proves | Used by tests |
|---|---|---|---|
| **A** | `tw_secfix_migrate` | Whether the committed migration history alone (`prisma migrate deploy`, exactly as `docker-entrypoint.sh` runs it) can build a schema from an **empty** database | No |
| **B** | `tw_secfix_main` | The **production-shaped** schema: the repository's own fresh-database recipe, then the real `migrate deploy`, the real server boot (startup DDL + `healAdditiveDrift`) and the canonical seed | **Yes (only this one)** |
| **C** | `tw_secfix_dbpush` | **Diagnostic only**: plain `prisma db push`, used solely to diff against B | No |

### 2.1 Mode A — migration path from an empty database (result)

| Item | Result |
|---|---|
| Command | `prisma migrate deploy` on an empty database |
| Exit code | **1** |
| Blocking migration | **`profile_notes`** (the first of 13 folder migrations in lexical order) |
| Error | Prisma `P3018`; PostgreSQL `42P01` — `relation "users" does not exist` |
| Migrations applied before the failure | 0 |
| Interpretation | The folder migrations are **incremental patches on top of an existing schema**. There is no base migration, so the production command cannot build a database from nothing. This was **recorded, not substituted**: Mode B uses the repository's documented recipe and states every deviation. |

Phase 0 guessed `saas_phase249_attendance_locked_period_tenant` would be the empty-DB blocker. That guess was wrong: the first migration already fails. `saas_phase249` fails for a different reason in Mode B (below).

### 2.2 Mode B — production-shaped fixture (result of the final build)

The steps follow `scripts/dr/drill/drill.sh` and `scripts/ci/image-checks.sh` (the repository's own fresh-database recipe), plus two steps those scripts omit: the folder-migration SQL is **executed**, not only recorded, and the server is booted **before** seeding so the startup DDL and the heal run against the schema the seed uses.

| Step | Command (from `backend/`) | Exit | Result |
|---|---|---|---|
| B1 | `prisma db push --accept-data-loss` (empty DB) | 0 | Base schema from `schema.prisma` (repository recipe step 1) |
| B2 | `ts-node --transpile-only prisma/run-all-migrations.ts` | 0 | **28/28** hand-written SQL migrations applied |
| B3 | for each of 13 folder migrations: `prisma db execute --file prisma/migrations/<m>/migration.sql`, then `prisma migrate resolve --applied <m>` | 12 × 0, **1 × 1**; resolve 13 × 0 | `saas_phase249_attendance_locked_period_tenant` **fails when executed**: `relation "attendance_locked_periods_tenant_year_month_key" already exists` (the object already exists from B1/B2; the migration is not idempotent). It is then recorded as applied, as the repository recipe does for all 13. |
| B4 | `prisma migrate deploy` | 0 | `No pending migrations to apply` |
| B5 | real server boot (`dist/src/main.js`, production mode) then stop | — | `drift-heal: 120/120 statements applied`; **startup DDL error logged**: `null value in column "updatedAt" of relation "finance_transaction_types" violates not-null constraint` (non-fatal; the app starts) |
| B6 | `ts-node --transpile-only prisma/seed.ts` with generated admin credentials | 0 | Roles, permissions, owner tenant `tempworks`, platform admin (`PlatformAdmin` SUPER) |
| B7 | `ts-node --transpile-only prisma/sync-permissions.ts` | 0 | Permission set synchronised |
| B8 | `seed-security.mjs` | 0 | Deterministic security seed (§2.3) |

**Schema comparison (Mode C vs Mode B), `pg_dump --schema-only`:** 615 lines only in B, 10 only in C.
- Only in B: 7 tables (`_prisma_migrations`, the fixture marker, and five tables created only by startup DDL/heal: `backup_schedule_claims`, `maintenance_record_attachments`, `maintenance_type`, `notification_email_outbox`, `storage_purge_queue`), 57 indexes and 12 `ALTER TABLE` statements.
- Only in C: the global unique indexes `employees_email_key` and `employees_employeeNumber_key` plus two `employees` tenant indexes (dropped or replaced by `saas_phase34_drop_employee_global_uniques` / `saas_phase33_per_tenant_uniques`), and a few column definitions.
- Consequence: **`schema.prisma` and the production-shaped schema disagree** (for example `Employee.email @unique` in `schema.prisma`, per-tenant uniqueness in production). A `db push` fixture would therefore test a different database from production; Phase 0 harness crashes attributed to E-4 are consistent with this.

### 2.3 Deterministic security seed

All ids are derived from labels (`detId(label)`, SHA-256 → UUID v4 layout), so every build produces identical ids. E-mail addresses use the reserved `.test` TLD; names are fictitious; files contain placeholder text.

| Entity | Records (final build) | Notes |
|---|---|---|
| Tenants | 2 (`sec-tenant-a`, `sec-tenant-b`) + owner tenant from the canonical seed | |
| Agencies | 3 | A1 (tenant A home), A2 (tenant A partner agency), B1 (tenant B home) |
| Users | 14 + platform admin | Per tenant: HR Manager, Recruiter, Read Only, Compliance Officer, Finance, "System Admin" **role** (no `PlatformAdmin` row), Agency Manager (partner agency); multi-membership users (A+B); a user with only a `REMOVED` membership; a 2FA user; the canonical platform admin (`PlatformAdmin` SUPER) |
| Tenant memberships | 17 | Includes ACTIVE (A+B) for 3 users and one REMOVED |
| Employees | 9 | Shared surname token for cross-tenant search; drivers in both tenants; one partner-agency employee; one `canView` grant and one `canView=false` grant; one **NULL-tenant legacy** employee |
| Agency access grants | 2 | `EmployeeAgencyAccess` |
| Applicants / candidates | 11 | Leads and candidates per tenant; one NULL-tenant |
| Documents | 32 | Per-tenant targets, per-operation sacrificial "victim" documents (patch, metadata, verify, renew, archive, unarchive, delete), **deliberately mismatched** `tenantId`/owner (both directions), NULL-tenant, soft-deleted (recycle bin), a live document for the hard-delete guard, and two stored-path probes (path escaping `uploads/`; loopback `http://` URL) |
| Contracts | 2 | One per tenant, linked to a document |
| Workflows / stages | 5 / 10 | Per tenant: one with an approval stage, one without; one NULL-tenant (global) template |
| Assignments / progress / notes | 6 / 6 / 12 | |
| Notifications | 4 | Tenant-specific, including victims for read/delete probes |
| Attendance, profile notes, audit logs, compliance alerts | 3 / 4 / 3 / 3 | Per tenant, including victims |

## 3. Fail-closed database safety guard

> Phase 1.0-R: superseded in part by §0 (dedicated instance, identity verification, markers, lock). Checks 1–5 below still apply, with the host restricted to `127.0.0.1` and the port to the instance port.

The guard (`lib/safety.mjs`) is **independent of the application's own environment classification** (`saas/tenancy/env-safety`). This matters because the server is started with `NODE_ENV=production`, which the application itself would classify as production. Every fixture step and every test connection must pass all of these checks; any doubt exits with code 2:

1. URL protocol `postgres:`/`postgresql:`; host literally `127.0.0.1`, `::1` or `localhost`; no `host`/`hostaddr`/TLS-file parameters.
2. Database name ∈ {`tw_secfix_main`, `tw_secfix_migrate`, `tw_secfix_dbpush`} (and the expected one for the step).
3. User = `tw_secfix`.
4. After connecting: `current_database()`, `current_user` and `inet_server_addr()` (loopback or Unix socket) must agree.
5. For every step after creation, and for every test: the marker table `_secfix_marker` must exist and contain the fixture token.
6. The shell must not carry real-environment variables (`DO_SPACES_*`, `BACKUP_SPACES_ACCESS_KEY`, `RESEND_API_KEY`, `DATABASE_CA_CERT`); a pre-set `DATABASE_URL` must itself pass checks 1–3; `backend/.env` must not exist.

Only the three approved database names can ever be dropped or created (by `build.mjs`). Self-tests `GUARD-URL-01`, `GUARD-ENV-01` and `GUARD-PILOT-01` run in every suite run.

## 4. Production-mode server (REV-002: pilot OFF)

| Property | How it is guaranteed |
|---|---|
| Real application, real HTTP pipeline | `node dist/src/main.js` (the Docker `CMD` after `migrate deploy`), global prefix `/api/v1`, global `ValidationPipe`, guards, interceptors and `ThrottlerGuard` all active |
| Production classification | `NODE_ENV=production` |
| **Tenant pilot OFF** | The environment is **built from an allow-list**, not inherited. `TENANT_PRISMA_PILOT_ENABLED`, `TENANT_PRISMA_PILOT_MODULES`, `TENANT_LOGIN_REQUIRED`, `MULTI_TENANT_ENABLED` and `TENANT_SAFE_REPORTS_ENABLED` are absent; the launcher refuses to start if any is supplied (`GUARD-PILOT-01`). The runner refuses if any is set in the shell. |
| Secrets | `JWT_SECRET` / `JWT_REFRESH_SECRET` freshly generated per build. One test (`AUTH-JWT-*`) deliberately starts a second instance **without** them (SEC-23). |
| No external traffic | `egress-guard.cjs` is preloaded; every non-loopback connection is refused and logged (0 attempts in the final runs) |
| Storage | `UPLOAD_STORAGE_DRIVER=local`; cwd `.work/server`, so `uploads/` is inside the git-ignored work folder |
| Throttler not weakened | Requests rotate over loopback source addresses `127.0.0.2…254` (each its own client IP); a 429 is retried after a pause |

**Pilot-ON vs pilot-OFF.** The existing `backend/scripts/saas/phase2/*` harnesses force the pilot ON and refuse production classification; they test a configuration production does not run (`07` §6, I-2). The Phase 1.0 suite is the **pilot-OFF** suite: it tests what production runs. No pilot-ON test is part of Phase 1.0; results from the two must never be mixed.

### 4.1 Configuration assumptions of the baseline

The results in `10` hold for this configuration. Where production may differ (BD-02, values still unknown), the affected findings are marked conditional:

| Variable | Baseline value | Affected findings |
|---|---|---|
| `TENANT_LOGIN_REQUIRED` | unset (legacy `/auth/login` path) | SEC-01 reproduces only if production also leaves it unset |
| `TENANT_SAFE_REPORTS_ENABLED` | unset | SEC-08 reproduces only if production also leaves it unset |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | set (generated), except in the SEC-23 test instance | SEC-23 |
| `TENANT_PRISMA_PILOT_ENABLED` | unset | All results are pilot-OFF |

## 5. Outcome accounting

> Phase 1.0-R: the outcome set, the classification order and the expectation format were extended (§0, `13` §3). The runner exit rule below is replaced by the manifest reconciliation in `13` §7.

Every test asserts the **secure** (or explicitly specified) behaviour. Assertions are never weakened to obtain a pass.

| Outcome | Meaning | Counts as success of the run? |
|---|---|---|
| `PASS` | Secure behaviour observed | Yes |
| `XFAIL` | A **declared** defect (entry in `expectations.mjs`, tied to a SEC id) was reproduced | Yes (expected) |
| `FAIL` | Unexpected security assertion failure | **No** |
| `XPASS` | A declared defect was not reproduced | **No** (the entry must be reviewed) |
| `SETUP_ERROR` | The test could not run: fixture/setup problem, unexpected exception, or a **positive** request rejected by input validation (400/422 means the test input is wrong, not that access control worked) | **No** |
| `OBSERVED` | Business-decision-dependent probe: the behaviour is recorded against labelled alternatives of a pending decision, never pass/fail | Yes (no verdict) |

- Runner exit code: `0` only if there is no `FAIL`, `XPASS` or `SETUP_ERROR`; `1` otherwise; `2` if the safety guard refuses.
- `node --test` sees `XFAIL`/`OBSERVED` as passing subtests with a diagnostic, and `FAIL`/`XPASS`/`SETUP_ERROR` as failing ones, so its own exit code is honest as well.
- Each result records the request trace (method, path with ids replaced by fixture labels, status, application error code), so a reviewer can see *why* a request was denied.
- **Skips:** none. No test is skipped.

### 5.1 Expectation entries

`expectations.mjs` holds 65 entries. Each has `sec`, `reason`, `basis` and `added`:

| basis / added | Count | Meaning |
|---|---|---|
| `phase0-static` / `initial` | 49 | Defects documented in `04` before any test ran |
| `phase0-static` / `run3` | 6 | Documented in `04`, but omitted from the first list (for example SEC-02 (iii) also affects `GET /documents/:id/file`, not only the bulk ZIP) |
| `phase1.0-observed` / `run3` | 10 | **New** defects first observed by this suite; registered in `04` as SEC-27…SEC-32 |

The raw counts of every run before and after these entries existed are reported in `10` §2, so the registration step is visible.

### 5.2 Documented fixture-level steps (not application behaviour)

| Test | Step | Why |
|---|---|---|
| `AUTH-2FA-PRESERVE-01` | Replaces the challenge's `codeHash` with the bcrypt hash of a known code | The real code is e-mailed; egress is blocked |
| `AUTH-REVOKE-*` | Sets the user's tenant-B membership to `REMOVED` mid-session, then restores it | Simulates an administrator revoking access |
| Document metadata probes | Restore the probe document's fields after each probe | Each field group starts from the same state |
| Post-conditions | Read-only `SELECT`s to verify that a denied request really changed nothing | A 403 alone does not prove no write happened |

## 6. Test inventory

| File | Tests | Areas |
|---|---|---|
| `00-safety-guard.test.mjs` | 3 | Harness self-test |
| `01-auth.test.mjs` | 18 | Server-side tenant derivation; client tenant/membership injection; login-v2 own/foreign/removed; switch own/foreign; refresh preserves tenant; switch → refresh; 2FA preserves tenant; revoked membership (access token and refresh); forged refresh tokens; platform admin; unauthenticated access |
| `02-documents.test.mjs` | 43 | List/search/KPIs; detail; file bytes (preview/download); by-entity; expiring; employee sub-resources; bulk ZIP; storage path/URL safety; same-tenant edit/verify/renew/archive/unarchive/delete; cross-tenant edit/verify/reject/renew/archive/unarchive; delete (decision probe); metadata allow-list (tenant/owner, status, file location, audit fields); upload same/cross; public upload; contracts; mismatched and NULL-tenant metadata (decision probes) |
| `03-employees.test.mjs` | 11 | List; search and `driversOnly` never widen scope (HR Manager and partner agency); agency grants; detail/update cross-tenant; export |
| `04-workflow.test.mjs` | 23 | List; by-id detail/board/candidates/stats; stage details; candidate assignments; notes add/delete; assignment delete; assign cross/same; tenant stamping; advance cross/same; approval; flag; reorder; stage and workflow rename; decision probes BD-06, BD-31, BD-32 |
| `05-notifications.test.mjs` | 10 | Own list; cross list; mark-read (single, bulk); delete; fan-out same tenant; fan-out cross tenant; recipients follow the document owner; preference mass-assignment; BD-08 probe |
| `06-modules.test.mjs` | 32 | Attendance (create/read/update/delete cross, invalid date); recycle bin (list, related, restore, hard delete, live-document guard); compliance (alerts, expiring, employee, alert update); profile notes; audit logs; reports; RBAC baseline; BD-01 probes |
| `90-jwt-secrets.test.mjs` | 2 | Server start without JWT secrets; token signed with the public default secret |
| **Total (Phase 1.0)** | **142** | 131 security tests + 11 decision probes |
| `00-safety-guard.test.mjs` (1.0-R) | 5 | adds `GUARD-OVERRIDE-01`, `GUARD-EGRESS-01` |
| `07-workflow-approvals-legacy.test.mjs` (1.0-R) | 21 | approval invariants (REV-012), SEC-09 L7/L10/L11, L12 probes |
| `08-coverage-gaps.test.mjs` (1.0-R) | 12 | saved-report run, attendance bulk-apply, static uploads, mass-assignment with positive controls, BD-07 probe |
| **Total (Phase 1.0-R)** | **175** | 159 security tests + 16 decision probes (one Phase 1.0 probe, `BD31-STAGE-APPROVAL-BYPASS`, became `WF-APPROVAL-GATE-ADVANCE-01` + `BD31-REQUIRES-APPROVAL-NO-APPROVERS`) |

Positive and negative cases: every module has at least one same-tenant positive test next to its cross-tenant negative tests, so a denial cannot come from a broken fixture.

## 7. Reproduction (REV-003)

From a clean checkout, on a machine with Node 22 and a local PostgreSQL ≥ 14 administered by the OS user `postgres`:

```bash
cd backend
```

```bash
npm ci
```

```bash
npm run build
```

```bash
env -i PATH="$PATH" HOME="$HOME" node test/security/run.mjs
```

- Phase 1.0-R: PostgreSQL **server binaries** (`/usr/lib/postgresql/<version>/bin`: `initdb`, `pg_ctl`, `postgres`, `pg_controldata`, `pg_dump`) are required; no running cluster and no superuser access to an existing cluster is needed or used.
- `env -i` is recommended: the runner refuses shells that carry production-like variables, and scrubs `PG*` variables.
- `run.mjs` rebuilds a new instance and fixture every time, because the tests mutate it. `--keep-db` leaves the instance running after the run for inspection. (`--no-rebuild` and `SECFIX_ADMIN_PSQL` were removed in Phase 1.0-R.)
- To build the fixture only: `node test/security/fixture/build.mjs`.
- Ports: `SECFIX_PORT` (default 39123), `SECFIX_PORT_NOSECRET` (39125), `SECFIX_CANARY_PORT` (39124), `SECFIX_PG_PORT` (54329).
- Self-tests alone: `node test/security/selftest/*.selftest.mjs` via `node --test` with `SECFIX_SELFTEST=1` (the LIVE database tests additionally need `SECFIX_LIVE=1` and a built instance).

**Outputs** (all in the git-ignored `backend/test/security/.work/`):

| File | Content |
|---|---|
| `secfix.env` (mode 600) | Generated test-only credentials. Never printed, never committed |
| `fixture-ids.json` | Label → id map (no secrets) |
| `evidence/fixture-build.json` | Every fixture step with exit code, Mode A result, migration results, schema diff counts, seed counts |
| `evidence/A-*.txt`, `B*.txt`, `C-*.txt` | Raw (sanitised) output of each fixture command |
| `evidence/schema-*.sql`, `schema-diff-C-vs-B.diff` | Schema dumps and diff |
| `evidence/test-results.json` / `.md` | Per-test outcome, SEC id, error, notes and request trace |
| `evidence/node-test-output.txt` | Full `node --test` output |
| `server.log`, `B5-server-bootstrap.log`, `egress-attempts.jsonl` | Server logs and blocked egress attempts |

**Sanitisation:** every evidence file passes through `sanitize()`, which replaces each generated secret with a placeholder and redacts connection-string passwords, JWT-shaped strings and bcrypt hashes. A post-run scan of the source tree and of every evidence file for each generated secret value found none (§8). The tables in `10` are copied from `evidence/test-results.md`.

## 8. Verification performed

| Check | Result |
|---|---|
| Full suite, run 4 (expectations complete) | 139 tests, 0 FAIL / 0 XPASS / 0 SETUP_ERROR, runner exit 0, `node --test` exit 0 |
| Full suite, run 5 (repeat, plus 3 guard self-tests) | 142 tests; the 139 shared tests produced **identical outcomes and observations** to run 4 (determinism) |
| Full suite, run 6 (positive controls added to 3 absence probes) | 142 tests; identical outcomes to run 5; runner exit 0, `node --test` exit 0 |
| Clean-checkout reproduction | `git clone` of the branch at the test commit → `npm ci` (exit 0) → `npm run build` (exit 0) → `node test/security/run.mjs` — result in `10` §2 |
| Secret scan | Every generated secret value searched in `backend/test/security` (outside `.work`) and in all `.work` evidence and logs: **0 occurrences** |
| Tracked files outside `backend/test/security` and `docs/` | Unchanged (`git status`); `backend/reports` untouched |
| **Phase 1.0-R** full suite on a fresh instance (R-2) and from a clean clone (R-4) | 175/175 reconciled; 80 PASS / 79 XFAIL / 16 OBSERVED; 0 FAIL / XPASS / SETUP_ERROR / INFRA_ERROR / BLOCKED; `node --test` 0; runner 0; R-2 vs R-4: 0 differences (`13` §2) |
| **Phase 1.0-R** self-tests | pure 69 pass / 0 fail (4 LIVE skipped by design); LIVE 10 pass / 0 fail |
| **Phase 1.0-R** secret scan | All generated secret values searched in every changed/new file and all evidence: 0 occurrences (only the fixed synthetic `*.test` admin address matches, which is not a secret) |

## 9. Limitations

- **Mode B is not a pure `migrate deploy` build** (Mode A proves that is impossible today). It is the repository's documented recipe. Real production databases evolved through history that cannot be replayed here; objects created by historical manual steps could still differ.
- The `saas_phase249` migration and the `finance_transaction_types` startup DDL error mean a fresh install depends on non-idempotent steps (`10` §6). Phase 1.0-R: the migration is no longer recorded as applied; attendance results are **qualified**; backlog in `15`.
- Phase 1.0-R: the egress guard covers Node processes started with `--require`; non-Node binaries and native sockets are bounded only by configuration and the container's network policy (`13` §4).
- Phase 1.0-R: SEC-09 L10 is latent (route shadowed) and `POST /attendance/bulk` rejects every body (BD-42); neither can be exercised end to end (`12` §7).
- Results hold for the configuration in §4.1. Production values (BD-02) are still unknown.
- Notification fan-out is observed through in-app rows. E-mail delivery is blocked by the egress guard (no e-mail attempt was observed in the final runs).
- Storage is the local driver. The Spaces (S3) driver was not exercised: it would need external access.
- The suite covers the paths listed in §6, not every endpoint of the application (for example vehicles, finance, job ads and agencies are out of Phase 1.0 scope).
- One cross-tenant PASS (`WF-APPROVE-CROSS-01`) is denied by the stage-responsibility check (`WORKFLOW.NOT_AN_APPROVER`), not by a tenant check. Tenant isolation is therefore **not demonstrated** for that path; see `10` §3.14.
