# 69 — Release Migration and Start-up Safety (L-1, L-2, MIG-01)

**Phase:** 7A, Package A (A2 – A6) · **Approvals:** P7A (1.1), P7-MIG-01 (1.2), 2026-12-05 (`77`)
**Commits:** `b2c1c73` MIG-01 baseline + consolidation, `a7fbe3e` L-2 tool + readiness, `84bbc26` L-1, `e12ee6f` fixture through the release path, `9ec0f06` evidence, `6fe3a5c` (E6: legacy harnesses on the release-installed schema)
**Scope:** local, disposable PostgreSQL instances only. No staging or production database was read or written.

## 1. What was wrong

| Id | Finding (independent review) | Consequence |
|---|---|---|
| L-1 | The application changed the schema at start-up: `src/main.ts` `runStartupMigrations()` and `PrismaService` `dropPolymorphicFkConstraints()` / `healAdditiveDrift()` ran 211 SQL statements (DDL, seeds and one destructive DELETE) on every boot; `docker-entrypoint.sh` additionally ran `prisma migrate deploy`. | An image start was an uncontrolled, concurrent, unaudited migration; several instances starting together raced; a failed statement was logged and ignored; a read-only database role could not start the app; the phantom-profile-photo DELETE removed rows on every boot. |
| MIG-01 | There was no supported way to build the schema: the 13 Prisma folder migrations assume a schema created by `prisma db push` plus 28 hand-written SQL files (`prisma/run-all-migrations.ts`) plus the start-up DDL; the 12 later feature migrations (SEC-35 … Phase 6) assume the start-up DDL had already run. | A fresh install depended on a recipe nobody owned; `prisma migrate deploy` on an empty database fails; upgrades were untestable. |
| L-2 | No release tool: migrations were applied by hand or by the container. | No lock, no ordering guarantee, no checksum verification, no evidence. |

## 2. Design

### 2.1 Original-import baseline (B0)

`prisma/release/baseline/` holds the schema produced by the original recipe of the imported revision `63527e8` (db push + 28 hand-written SQL files + the 13 folder migrations), rebuilt reproducibly by `scripts/release/build-baseline.mjs`:

| Artifact | SHA-256 |
|---|---|
| `original-import-baseline.sql` (schema) | `a800e19dbcf496a74acc86369b3ca1033c9fe86d4905436215e2ae5a1be574a5` |
| `original-import-reference-data.sql` | `01e2584b5c072d03b6c3e9b06d7da908c91ae2800829d63e77898a06fface991` |
| catalog of B0 (87 tables) | `7c119e6c9a2584fca2ea1c87e67d2bdf2588b13b69e14b873aa851c337ce7f35` |

Reproducibility: two independent rebuilds gave the same catalog hash, an equal schema dump and equal reference data (`evidence/phase7a/baseline-repro.log`); `--verify` against the committed baseline: `MATCH` (`baseline-verify.log`).

### 2.2 Start-up DDL moved into one controlled migration

`saas_p7a_1_startup_schema_consolidation` carries every statement the application used to run at start-up, captured verbatim from the source by `scripts/release/lib/capture-startup-ddl.mjs` (a recording client that executes nothing). Of the 211 statements: **162 KEEP** (byte-for-byte), **16 REPLACE** blocks (same effect, set-based / guarded; seeds never overwrite existing values; `updatedAt` explicit — FIX-01), **1 EXCLUDED** (S081: the phantom-profile-photo DELETE — historical data is preserved). Every statement is idempotent, so on a database that already booted an earlier release the migration changes nothing. It runs first among the release migrations. No down migration (it would drop data-bearing columns); recovery is forward-only or a restore (§6). The full statement map is in Appendix A.

### 2.3 Release manifest

`prisma/release/release-manifest.json` lists, in the approved order, the 13 historical migrations (already applied in every existing installation, never edited, checksums recorded) and the 13 release migrations, each with its SHA-256; `prisma/release/expected-schema.json` is the catalog of a verified fresh install. Inventory in §5.

### 2.4 `release-migrate` (L-2)

`node scripts/release/release-migrate.mjs <status|install|upgrade|verify> --db=<loopback url> --local-only --release-sha=<40-hex>`:

- **status / verify** — read-only (history, manifest, catalog vs `expected-schema.json`).
- **install** — EMPTY database only: B0 schema + reference data in one transaction, verified against the B0 catalog BEFORE the 13 historical migrations are recorded with the verified-baseline marker (`tempworks:baseline-verified:<schema sha>`; a migration is never recorded without verified postconditions), then every release migration through the guarded executor.
- **upgrade** — only a database whose 13 historical migrations are recorded with the approved checksums: read-only preflight of every pending migration, then each pending migration in its own verified transaction, in the approved order.
- Advisory lock `tempworks.release-migrate` (a second run is refused `RELEASE_LOCKED`); a change between preflight and execution is detected inside the locked transaction (`PREFLIGHT_CHANGED`).
- **Refusals** (exit 1, evidence written): no `--local-only`; `NODE_ENV=production`; non-loopback host; a database name that is not a disposable local name (`p<N>_val_*`, `tw_local_*`) or exactly `--allow-db` (never containing "prod"); missing / wrong release SHA or modified tracked migration / tool files; inconsistent manifest; install on a non-empty database (`INSTALL_TARGET_NOT_EMPTY`); upgrade with unknown or rewritten history (`UNKNOWN_MIGRATION_IN_HISTORY`, `MIGRATION_REWRITTEN`, `FAILED_MIGRATION_UNRESOLVED`).
- It never edits an applied migration file, never rewrites or fabricates history rows.

Running it against staging or production is a separately authorized operation (Phase 7B / 7C, `74`, `75`).

### 2.5 Start-up readiness (L-1)

`src/schema/schema-readiness.ts` is the single definition of "ready": the migration history and the catalog (tables, columns, indexes, constraints incl. validation state, enums) are compared with `expected-schema.json` inside a READ ONLY transaction. Before listening, the application runs it and exits non-zero with a summary when the schema is not exactly this release's (`HISTORY_MISSING`, `MIGRATION_NOT_APPLIED`, `MIGRATION_CHECKSUM_MISMATCH`, `UNKNOWN_MIGRATION_IN_HISTORY`, `MIGRATION_FAILED_UNRESOLVED`, `TABLE_MISSING`, `COLUMN_MISSING` / `_INCOMPATIBLE`, `INDEX_MISSING` / `_INCOMPATIBLE` / `_INVALID`, `CONSTRAINT_MISSING` / `_INCOMPATIBLE` / `_NOT_VALIDATED`, `ENUM_MISSING` / `_INCOMPATIBLE`). There is no bypass flag (`SKIP_MIGRATIONS`, `SKIP_SCHEMA_CHECK`, `SCHEMA_READINESS`, `NODE_ENV` all tested). CHECK constraints are compared by canonical boolean structure, so a dump-restored database (PostgreSQL flattens nested AND groups) is accepted while any other difference is refused (`scripts/release/tests/check-canonical.test.mjs`). `docker-entrypoint.sh` runs no migration tool. The settings and notification services no longer create or alter tables lazily.

## 3. Verification (local, disposable instances)

| Evidence | Result |
|---|---|
| `evidence/phase7a/migration-paths-validation.json` (`validate-migration-paths.mjs`, PostgreSQL 16) | **50 / 50 checks**: E1 fresh install (history: 13 historical rows with the baseline marker + 13 release rows; checksums equal the files; verify ready; FIX-01 seeds the 12 existing finance types, no new types); E2 upgrade of the original imported schema — catalog equal to E1; E3 upgrade of a production-shaped synthetic database — pre-existing rows unchanged outside the documented conversions, the phantom-photo DELETE no longer runs, an existing system setting is never overwritten, finance types not seeded into a non-empty table, legacy single deduction backfilled exactly once, NULL-tenant historical lock row preserved, `applicants.email` without unique index — catalog equal to E1; E4 partial bases (baseline + first 1 / 2 / 8 release migrations) then upgrade — each equal to E1; E5 upgrade of the Phase 6 schema; E6 conflicting definition refused, earlier migrations kept, conflicting object untouched; E7 injected failure: nothing left behind, not recorded, re-run completes, catalog equal; E8 repeated upgrade is a no-op; E9 two concurrent upgrades: one runs, the other `RELEASE_LOCKED`, nothing recorded twice, `PREFLIGHT_CHANGED` detected; R: ten refusal cases change nothing |
| `evidence/phase7a/startup-safety-container.json` (`startup-safety-container.mjs`, the real image `tempworks-backend:p7a-local`) | **40 / 40 checks**: T1 a ready schema starts and answers HTTP, the log reports the read-only result; T2 an older / partial / foreign database is refused with the specific code (HISTORY_MISSING, COLUMN_MISSING, TABLE_MISSING, INDEX_MISSING, INDEX_INCOMPATIBLE, INDEX_INVALID, CONSTRAINT_MISSING, CONSTRAINT_NOT_VALIDATED, ENUM_INCOMPATIBLE, MIGRATION_CHECKSUM_MISMATCH, UNKNOWN_MIGRATION_IN_HISTORY) and left unchanged; T3/T4 no migration tool, no DDL during start (statement log); T5 three simultaneous starts change nothing; T6 restart changes nothing; T7 no bypass; T8 a database restored from an older backup is refused, DR scripts contain no migration command |
| `evidence/phase7a/guarded-executor-selftest.json` | **157 / 157** guarded-executor scenarios |
| `evidence/phase7a/check-canonical-tests.tap` | CHECK canonicalization tests pass |
| E6 gate step 11 (`release-gate.sh migrations`, Phase 7A final run) | `check-canonical` tests pass; `release-migrate install` → `verify` → `status` on a fresh disposable cluster: OK; a second install refused `INSTALL_TARGET_NOT_EMPTY` (`evidence/phase7a/gate/step11-migrations/`: canonical tests 6 / 6, install, verify, status, refusal) |
| E6 gate step 10 (legacy harnesses) | the 22 legacy harnesses run on a schema installed ONLY through `release-migrate` (`72` §6) |
| Security fixture | every security-suite run builds its database through the release path (mode A install; mode B 63527e8 recipe for history B1–B3, release upgrade, server readiness) — `e12ee6f` |

**Previously applied migrations preserved.** The 13 historical folder migrations are byte-identical to the imported revision (their checksums in §5 are the files' checksums; `release-migrate` refuses an upgrade whose recorded checksum differs, `MIGRATION_REWRITTEN`). No history row is created for a migration whose postconditions were not verified.

## 4. Known limitations (recorded, not hidden)

1. **Prisma model drift — `Employee.email` / `employeeNumber`.** `schema.prisma` still declares them `@unique`; the canonical chain (saas_phase33 / saas_phase34) replaced the global uniques by per-tenant partial unique indexes, which Prisma cannot express. The release tool and the readiness check use the catalog, not the Prisma model, so the supported schema is correct. Consequence found in Phase 7A: any `upsert({ where: { email } })` needs the dropped index (`42P10`). No application code does this; the synthetic seed did and was fixed (`6fe3a5c`). `prisma db push` is NOT a supported install path (it would recreate the global uniques).
2. **Production history unknown.** Which of the 13 historical migrations, which hand-written SQL files and which start-up statements actually ran on production is not known to the implementer. `release-migrate upgrade` refuses an unknown history instead of guessing; the read-only comparison is Phase 7B (`74`).
3. **No down migrations** for the consolidation migration; recovery is forward-only or a restore (§6).
4. **Older images after the upgrade.** An image of an earlier release would run its start-up DDL against an upgraded database; the statements are idempotent, but mixed-version operation is not supported. The rollout order is part of the Phase 7C rehearsal (`75`).

## 5. Migration inventory and checksums

Historical (already applied in existing installations; never edited; recorded with the baseline marker on a fresh install):

| # | Migration | SHA-256 |
|---|---|---|
| H1 | profile_notes | `ff2c6ef0d70e2a7148008af8b42a341c6f24036ed3c6692428d0d15c0989cd8b` |
| H2 | saas_phase0_foundations | `6a299aac0378076d157d8b2626305a7075a40d93ed4dacb0d1cbb4e3c52955bb` |
| H3 | saas_phase1_tenant_backfill_prepare | `13948ddf56c7389dd8017ccda2092b3042d80b3859be13f90ba36f42305a4d84` |
| H4 | saas_phase249_attendance_locked_period_tenant | `832d534f93f79ef43b490c204a839592d3d824ec682655ce83e13591e0025a93` |
| H5 | saas_phase263_workflow_tenant_scope | `5f112e1e5cd2369786b8a4605061e89c1be3067c3c917c2605883f345ecb977c` |
| H6 | saas_phase29_jobads_tenantid | `da39961e336696bbd707510f5ee5dae71f61c9d49275b2ebabf55b0ddecc59d5` |
| H7 | saas_phase2_tenantid_denorm | `13a255702eddac34a5af6ba49312bcfcffa7b9034ab8b69ddfe3c88137c83ca7` |
| H8 | saas_phase310_platform_audit_log | `7f351f6d3fb7d814ac7d1d678efb63e908e6969035e3a31f70cb31a161187e01` |
| H9 | saas_phase316_jobtype_soft_delete | `b69ed11782215d5dd7ce49d0de889a978bd6f7bbd35b3b2bff847571657c9875` |
| H10 | saas_phase319_workshop_tenant_scope | `36dc8ffae4774359259eed01e9bec8b158f149e4239f89b8ce12020b540fadb2` |
| H11 | saas_phase33_per_tenant_uniques | `cb4036813d42395912bef5ef3c51cb97ff00097531c86a05e4d25d56c832eb5b` |
| H12 | saas_phase34_drop_employee_global_uniques | `c83bad89781ae352a075cdad1b74e008d815ea60563412c0b852daf03ad82970` |
| H13 | saas_phase39_drop_agency_is_system | `fe411ac9871fd805aee706222423c90913552ca669fedf6a40948ea25162cd4f` |

Release (applied by `release-migrate`, in this order; real dependency order — each later one was written for a database on which the earlier ones and the start-up DDL had run):

| # | Migration | Origin | SHA-256 |
|---|---|---|---|
| R1 | saas_p7a_1_startup_schema_consolidation | Phase 7A (L-1) | `22b0c10779fa5fadd84c9cc77c262c7018cb9838b386c36a9301e17685b141c7` |
| R2 | saas_sec35_attendance_lock_isolation | Phase 3 (SEC-35) | `3fde0857e25d481e95f709350c3fcf117248b878e9faaf44ad55176549db997d` |
| R3 | saas_tw006_contract_termination_document | Phase 4 (TW-006) | `64783e9d47b7ff61e1e2c3738a7c516b9949af75157d5340ae80b582bce4505f` |
| R4 | saas_bd32_unified_profile_notes | Phase 4 (BD-32) | `28d6460655768162b44195e673fb35bf6f7a355cd212dba04d84b26d940490a3` |
| R5 | saas_tw005_document_procurement | Phase 4 (TW-005) | `519930e29a30c96f38a95f40e276260db0e7559f3ec9a3f4f784c71bd1782e37` |
| R6 | saas_tw023_document_notification_mute | Phase 5 (TW-023) | `dd094ce3e56ffec79b18e8976f3a37797df329770dca08afa844268485fbd30f` |
| R7 | saas_tw022_expiry_reminder_intervals | Phase 5 (TW-022) | `c656fbab6f847f3e5d51e1506309df21ce27467ffb5a437584b6338adf56d7a4` |
| R8 | saas_tw021_notification_delivery_controls | Phase 5 (TW-021) | `0d921fcfda3c7d3fefeeeba3364850d8cd4c10738ce7ff69909c6eb7ebd90387` |
| R9 | saas_twp6_1_notification_reliability | Phase 6 | `5a7d88bfad2bc9a24a20e49d0f098a336a4b632f8f0ff1bbace7ad1de88cec87` |
| R10 | saas_twp6_2_document_requirement_refs | Phase 6 (F-1) | `b249088249b56c90021643d3e916b3c72f852751afe5ab226ee2352f452331c7` |
| R11 | saas_twp6_3_note_reminders | Phase 6 (TW-019) | `e831d642df6de453a97d9c3d70612349790e1dd2155e1f06124ac94af6eec0df` |
| R12 | saas_twp6_4_appointments | Phase 6 (TW-020) | `8f5cd963a31f94d108eb7d4d02d11407d42f79bd620c738a2ece844a48a4feee` |
| R13 | saas_twp6_5_financial_batches | Phase 6 (TW-026) | `100c12de08f4060d657b4d7ca11105dda17739f65f353b77a6ed53d6b4590b6e` |

The 28 hand-written SQL files under `prisma/migrations/*.sql` are part of the original recipe and therefore of B0; they are not run separately on a supported install.

## 6. Recovery (migration recovery runbook)

- **A release migration fails** (install or upgrade): its transaction rolls back; nothing of it is recorded; earlier migrations stay recorded accurately (E7). Fix the cause, re-run the same command; it continues from the first unrecorded migration.
- **Refusal `MIGRATION_REWRITTEN` / `UNKNOWN_MIGRATION_IN_HISTORY` / `FAILED_MIGRATION_UNRESOLVED`**: stop. Do not edit history rows. Compare read-only (Phase 7B) and escalate; resolution needs a separate decision.
- **The application refuses to start**: the log names the readiness code. Run `release-migrate status` (read-only). Never add a bypass; never run `prisma migrate deploy` or `db push` against the database.
- **Rollback**: forward-only for R1; for a failed release roll back by restoring the pre-release backup (`70`), which the readiness check of the older image accepts.
- **Concurrent operators**: the advisory lock refuses the second run (`RELEASE_LOCKED`); wait, do not kill the running one.
- **Permissions are not part of the release migration.** Never run `npm run db:sync-permissions` or `prisma db seed` against an existing installation. Both delete a system role's grants and re-insert the code defaults, without a transaction: revocations are restored and custom grants are removed (REV-078, `79`). Grants change only through an approved change set once D-07 is decided.

## Appendix A — start-up statement traceability (211 captured statements → `saas_p7a_1_startup_schema_consolidation`)

Ids are the capture order (`capture-startup-ddl.mjs` on the pre-Phase-7A source); each row is one block of the migration.

| Statement ids | Disposition | Block |
|---|---|---|
| S001, S002 | REPLACE | applicants.email must not be unique (same effect as the start-up lookup + per-row DROP) |
| S003 | KEEP | main.ts runStartupMigrations |
| S004 | KEEP | main.ts runStartupMigrations |
| S005 | KEEP | main.ts runStartupMigrations |
| S006 | KEEP | main.ts runStartupMigrations |
| S007 | KEEP | main.ts runStartupMigrations |
| S008 | KEEP | main.ts runStartupMigrations |
| S009 | KEEP | main.ts runStartupMigrations |
| S010 | KEEP | main.ts runStartupMigrations |
| S011 | KEEP | main.ts runStartupMigrations |
| S012 | KEEP | main.ts runStartupMigrations |
| S013 | KEEP | main.ts runStartupMigrations |
| S014 | KEEP | main.ts runStartupMigrations |
| S015, S016, S017, S018, S019, S020, S021, S022, S023, S024, S025, S026, S027 | REPLACE | seed the existing defaults once, only when the table is empty; "updatedAt" given explicitly (FIX-01) |
| S028 | KEEP | main.ts runStartupMigrations |
| S029 | KEEP | main.ts runStartupMigrations |
| S030 | KEEP | main.ts runStartupMigrations |
| S031 | KEEP | main.ts runStartupMigrations |
| S032 | KEEP | main.ts runStartupMigrations |
| S033 | KEEP | main.ts runStartupMigrations |
| S034 | KEEP | main.ts runStartupMigrations |
| S035 | KEEP | main.ts runStartupMigrations |
| S036 | KEEP | main.ts runStartupMigrations |
| S037 | KEEP | main.ts runStartupMigrations |
| S038 | KEEP | main.ts runStartupMigrations |
| S039 | KEEP | main.ts runStartupMigrations |
| S040 | KEEP | main.ts runStartupMigrations |
| S041 | KEEP | main.ts runStartupMigrations |
| S042 | KEEP | main.ts runStartupMigrations |
| S043 | KEEP | main.ts runStartupMigrations |
| S044 | KEEP | main.ts runStartupMigrations |
| S045 | KEEP | main.ts runStartupMigrations |
| S046 | KEEP | main.ts runStartupMigrations |
| S047, S048, S049, S050, S051, S052, S053, S054 | REPLACE | seed the existing defaults once, only when the table is empty; "updatedAt" given explicitly (FIX-01) |
| S055 | KEEP | main.ts runStartupMigrations |
| S056 | KEEP | main.ts runStartupMigrations |
| S057, S058 | REPLACE | insert the existing default only when the key is missing |
| S059, S060 | REPLACE | insert the existing default only when the key is missing |
| S061, S062 | REPLACE | insert the existing default only when the key is missing |
| S063, S064 | REPLACE | insert the existing default only when the key is missing |
| S065, S066 | REPLACE | insert the existing default only when the key is missing |
| S067, S068 | REPLACE | insert the existing default only when the key is missing |
| S069, S070 | REPLACE | insert the existing default only when the key is missing |
| S071, S072 | REPLACE | insert the existing default only when the key is missing |
| S073, S074 | REPLACE | insert the existing default only when the key is missing |
| S075, S076 | REPLACE | insert the existing default only when the key is missing |
| S077, S078 | REPLACE | insert the existing default only when the key is missing |
| S079, S080 | REPLACE | insert the existing default only when the key is missing |
| S081 | EXCLUDED | the former start-up DELETE of "phantom profile-photo" document rows is NOT |
| S082 | KEEP | main.ts runStartupMigrations |
| S083 | KEEP | main.ts runStartupMigrations |
| S084 | KEEP | main.ts runStartupMigrations |
| S085 | KEEP | prisma.service.ts dropPolymorphicFkConstraints |
| S086 | KEEP | prisma.service.ts dropPolymorphicFkConstraints |
| S087 | KEEP | prisma.service.ts dropPolymorphicFkConstraints |
| S088 | KEEP | prisma.service.ts dropPolymorphicFkConstraints |
| S089 | KEEP | prisma.service.ts dropPolymorphicFkConstraints |
| S090 | KEEP | prisma.service.ts dropPolymorphicFkConstraints |
| S091 | REPLACE | applicants.email must not be unique (same effect as the start-up lookup + per-row DROP) |
| S092 | KEEP | prisma.service.ts healAdditiveDrift |
| S093 | KEEP | prisma.service.ts healAdditiveDrift |
| S094 | KEEP | prisma.service.ts healAdditiveDrift |
| S095 | KEEP | prisma.service.ts healAdditiveDrift |
| S096 | KEEP | prisma.service.ts healAdditiveDrift |
| S097 | KEEP | prisma.service.ts healAdditiveDrift |
| S098 | KEEP | prisma.service.ts healAdditiveDrift |
| S099 | KEEP | prisma.service.ts healAdditiveDrift |
| S100 | KEEP | prisma.service.ts healAdditiveDrift |
| S101 | KEEP | prisma.service.ts healAdditiveDrift |
| S102 | KEEP | prisma.service.ts healAdditiveDrift |
| S103 | KEEP | prisma.service.ts healAdditiveDrift |
| S104 | KEEP | prisma.service.ts healAdditiveDrift |
| S105 | KEEP | prisma.service.ts healAdditiveDrift |
| S106 | KEEP | prisma.service.ts healAdditiveDrift |
| S107 | KEEP | prisma.service.ts healAdditiveDrift |
| S108 | KEEP | prisma.service.ts healAdditiveDrift |
| S109 | KEEP | prisma.service.ts healAdditiveDrift |
| S110 | KEEP | prisma.service.ts healAdditiveDrift |
| S111 | KEEP | prisma.service.ts healAdditiveDrift |
| S112 | KEEP | prisma.service.ts healAdditiveDrift |
| S113 | KEEP | prisma.service.ts healAdditiveDrift |
| S114 | KEEP | prisma.service.ts healAdditiveDrift |
| S115 | KEEP | prisma.service.ts healAdditiveDrift |
| S116 | KEEP | prisma.service.ts healAdditiveDrift |
| S117 | KEEP | prisma.service.ts healAdditiveDrift |
| S118 | KEEP | prisma.service.ts healAdditiveDrift |
| S119 | KEEP | prisma.service.ts healAdditiveDrift |
| S120 | KEEP | prisma.service.ts healAdditiveDrift |
| S121 | KEEP | prisma.service.ts healAdditiveDrift |
| S122 | KEEP | prisma.service.ts healAdditiveDrift |
| S123 | KEEP | prisma.service.ts healAdditiveDrift |
| S124 | KEEP | prisma.service.ts healAdditiveDrift |
| S125 | KEEP | prisma.service.ts healAdditiveDrift |
| S126 | KEEP | prisma.service.ts healAdditiveDrift |
| S127 | KEEP | prisma.service.ts healAdditiveDrift |
| S128 | KEEP | prisma.service.ts healAdditiveDrift |
| S129 | KEEP | prisma.service.ts healAdditiveDrift |
| S130 | KEEP | prisma.service.ts healAdditiveDrift |
| S131 | KEEP | prisma.service.ts healAdditiveDrift |
| S132 | KEEP | prisma.service.ts healAdditiveDrift |
| S133 | KEEP | prisma.service.ts healAdditiveDrift |
| S134 | KEEP | prisma.service.ts healAdditiveDrift |
| S135 | KEEP | prisma.service.ts healAdditiveDrift |
| S136 | KEEP | prisma.service.ts healAdditiveDrift |
| S137 | KEEP | prisma.service.ts healAdditiveDrift |
| S138 | KEEP | prisma.service.ts healAdditiveDrift |
| S139 | KEEP | prisma.service.ts healAdditiveDrift |
| S140 | KEEP | prisma.service.ts healAdditiveDrift |
| S141 | KEEP | prisma.service.ts healAdditiveDrift |
| S142 | KEEP | prisma.service.ts healAdditiveDrift |
| S143 | KEEP | prisma.service.ts healAdditiveDrift |
| S144 | KEEP | prisma.service.ts healAdditiveDrift |
| S145 | KEEP | prisma.service.ts healAdditiveDrift |
| S146 | KEEP | prisma.service.ts healAdditiveDrift |
| S147 | KEEP | prisma.service.ts healAdditiveDrift |
| S148 | KEEP | prisma.service.ts healAdditiveDrift |
| S149 | KEEP | prisma.service.ts healAdditiveDrift |
| S150 | KEEP | prisma.service.ts healAdditiveDrift |
| S151 | KEEP | prisma.service.ts healAdditiveDrift |
| S152 | KEEP | prisma.service.ts healAdditiveDrift |
| S153 | KEEP | prisma.service.ts healAdditiveDrift |
| S154 | KEEP | prisma.service.ts healAdditiveDrift |
| S155 | KEEP | prisma.service.ts healAdditiveDrift |
| S156 | KEEP | prisma.service.ts healAdditiveDrift |
| S157 | KEEP | prisma.service.ts healAdditiveDrift |
| S158 | KEEP | prisma.service.ts healAdditiveDrift |
| S159 | KEEP | prisma.service.ts healAdditiveDrift |
| S160 | KEEP | prisma.service.ts healAdditiveDrift |
| S161 | KEEP | prisma.service.ts healAdditiveDrift |
| S162 | KEEP | prisma.service.ts healAdditiveDrift |
| S163 | KEEP | prisma.service.ts healAdditiveDrift |
| S164 | KEEP | prisma.service.ts healAdditiveDrift |
| S165 | KEEP | prisma.service.ts healAdditiveDrift |
| S166 | KEEP | prisma.service.ts healAdditiveDrift |
| S167 | KEEP | prisma.service.ts healAdditiveDrift |
| S168 | KEEP | prisma.service.ts healAdditiveDrift |
| S169 | KEEP | prisma.service.ts healAdditiveDrift |
| S170 | KEEP | prisma.service.ts healAdditiveDrift |
| S171 | KEEP | prisma.service.ts healAdditiveDrift |
| S172 | KEEP | prisma.service.ts healAdditiveDrift |
| S173 | KEEP | prisma.service.ts healAdditiveDrift |
| S174 | KEEP | prisma.service.ts healAdditiveDrift |
| S175 | KEEP | prisma.service.ts healAdditiveDrift |
| S176 | KEEP | prisma.service.ts healAdditiveDrift |
| S177 | KEEP | prisma.service.ts healAdditiveDrift |
| S178 | KEEP | prisma.service.ts healAdditiveDrift |
| S179 | KEEP | prisma.service.ts healAdditiveDrift |
| S180 | KEEP | prisma.service.ts healAdditiveDrift |
| S181 | KEEP | prisma.service.ts healAdditiveDrift |
| S182 | KEEP | prisma.service.ts healAdditiveDrift |
| S183 | KEEP | prisma.service.ts healAdditiveDrift |
| S184 | KEEP | prisma.service.ts healAdditiveDrift |
| S185 | KEEP | prisma.service.ts healAdditiveDrift |
| S186 | KEEP | prisma.service.ts healAdditiveDrift |
| S187 | KEEP | prisma.service.ts healAdditiveDrift |
| S188 | KEEP | prisma.service.ts healAdditiveDrift |
| S189 | KEEP | prisma.service.ts healAdditiveDrift |
| S190 | KEEP | prisma.service.ts healAdditiveDrift |
| S191 | KEEP | prisma.service.ts healAdditiveDrift |
| S192 | KEEP | prisma.service.ts healAdditiveDrift |
| S193 | KEEP | prisma.service.ts healAdditiveDrift |
| S194 | KEEP | prisma.service.ts healAdditiveDrift |
| S195 | KEEP | prisma.service.ts healAdditiveDrift |
| S196 | KEEP | prisma.service.ts healAdditiveDrift |
| S197 | KEEP | prisma.service.ts healAdditiveDrift |
| S198 | KEEP | prisma.service.ts healAdditiveDrift |
| S199 | KEEP | prisma.service.ts healAdditiveDrift |
| S200 | KEEP | prisma.service.ts healAdditiveDrift |
| S201 | KEEP | prisma.service.ts healAdditiveDrift |
| S202 | KEEP | prisma.service.ts healAdditiveDrift |
| S203 | KEEP | prisma.service.ts healAdditiveDrift |
| S204 | KEEP | prisma.service.ts healAdditiveDrift |
| S205 | KEEP | prisma.service.ts healAdditiveDrift |
| S206 | KEEP | prisma.service.ts healAdditiveDrift |
| S207 | KEEP | prisma.service.ts healAdditiveDrift |
| S208 | KEEP | prisma.service.ts healAdditiveDrift |
| S209 | KEEP | prisma.service.ts healAdditiveDrift |
| S210 | KEEP | prisma.service.ts healAdditiveDrift |
| S211 | KEEP | prisma.service.ts healAdditiveDrift |

## Phase 7A-RBAC: permissions at start-up, restore and initialization

- Start-up never synchronizes permissions: no command run by the container entrypoint grants or revokes a role permission (`82` §2; the legacy `db:sync-permissions` is the read-only report P4).
- The only additive schema change is `role_permission_changes` (D-07 history), installed through the release migration path; no previously applied migration was rewritten (MIG-01 unchanged).
- **A restored installation is not a fresh one.** P1 fresh installation refuses a database that has any role, grant or history row (`FRESH_INSTALL_REFUSED`, A7-14), so a restored database keeps its custom grants, recorded revocations and history; P2 registration on it creates definitions only and grants nobody (A7-1/2/3). Verified by the permission-safety tests and by the secure restore drill's C11 (`70` §6): a customized grant and a revoked default grant, with their history, survive backup, restore and the restored application's start-up unchanged; the ten authorization tables are identical.
- Seed (`prisma/seed.ts`) on an existing installation runs P3 only (absent catalog roles); it never changes an existing role's grants (A7-4/5/6/7, A7-P3).

## PD-REV082-01 and Phase 7B (2026-12-07)

- PD-REV082-01 adds **no** migration and changes no applied migration; the release manifest still has 13 historical and 14 release entries (`90` §2).
- The production migration history, checksums and catalog were **not** observed: Phase 7B is BLOCKED by missing read-only access (`89`). The expected baseline and the decision procedure per observation are in `90`. `release-migrate` stays local-only and was not run against any operational target.
