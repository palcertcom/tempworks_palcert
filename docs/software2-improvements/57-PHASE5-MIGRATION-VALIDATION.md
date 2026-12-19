# 57 — Phase 5 Migration Validation (local only)

| Field | Value |
|---|---|
| Authorization | P5-NOTIFICATION-SCHEMA (`58` §1.5): narrowly scoped migrations for document mute, configurable intervals, delivery deferral and de-duplication; existing fields and tables reused where possible; **local testing only** |
| Migrations | `saas_tw023_document_notification_mute`, `saas_tw022_expiry_reminder_intervals`, `saas_tw021_notification_delivery_controls` (`backend/prisma/migrations/`) |
| Tools | Guarded executor `backend/scripts/saas/migrate/guarded-executor.mjs` (REV-065), its manifest and committed expected catalogs (`expected/*.json`), self-test `executor-selftest.mjs`; Phase 4 validation `scripts/saas/phase4/migration-validation.mjs` |
| Result | Executor self-test **74 / 74 PASS**; Phase 4 migration validation **102 / 102 PASS** (re-run with the Phase 5 code). Loopback, disposable `p5_val_*` / `p4_val_*` databases only, synthetic rows |
| Not done | No production migration, no production backfill, no shared database. A local pass is **not** authorization to run anything in production. `prisma db push` is not used as evidence of correctness (it appears only as a second schema shape that must reach the same catalog) |

## 1. What each migration adds

All three are additive, idempotent (`IF NOT EXISTS`, guarded `DO` blocks), self-verifying (they raise and roll back when an object exists with another shape) and run in one transaction each.

| Migration | Objects | Existing data |
|---|---|---|
| TW-023 mute | `documents`: `notificationsMutedAt` (timestamp), `notificationsMutedById` (text), `notificationsMuteReason` (text), all nullable; index on `notificationsMutedAt`; CHECK `documents_notification_mute_chk`: either all three are null, or all three are set and the trimmed reason is 1–500 characters | No row changes: every existing document is unmuted |
| TW-022 intervals | `document_types.expiryReminderDays` (integer array, nullable); CHECK `document_types_expiry_reminder_days_chk`: null or empty (= inherit), or 1–6 values, one-dimensional, no NULL element, each 1..365, strictly descending (distinct) | No row changes: every type inherits |
| TW-021 delivery | On the **existing** `notification_email_outbox` (reused; it was previously created only by the application's boot DDL, so the migration also contains its `CREATE TABLE IF NOT EXISTS`): `notBefore`, `deferredReason`, `eventClass`, `documentId`, `claimedAt`, `claimToken`, index (`status`, `notBefore`), CHECK `notification_email_outbox_deferral_chk` (WEEKEND needs `notBefore`; known classes only; `claimedAt` and `claimToken` set together). New table `notification_dedup_ledger` with unique key (`tenantKey`, `recipientUserId`, `documentId`, `expiryLifecycle`, `eventType`, `intervalDays`, `channel`), a `documentId` index and a channel CHECK (`IN_APP`, `EMAIL`) | Existing outbox rows keep their values; new columns are null (immediately due, unclassified = transactional) |

Not added: no `DocumentStatus` value (mute is not a status); no reuse of `renewalPeriodDays`; no change to `notification_rules` or `system_settings` (the global list is a `system_settings` row written by the application). The stable document-type-reference migration (P4-DOCUMENT-TYPE-ID) is **not** part of Phase 5 (§6).

## 2. Executor self-test (74 / 74)

`node scripts/saas/migrate/executor-selftest.mjs --admin=<loopback admin URL>` on throw-away `p5_val_*` databases (all dropped afterwards). Evidence: `evidence/phase5/executor-selftest.json`.

| Group | Checks |
|---|---|
| E1–E6 environment | refused without `--local-only`, on a non-loopback host, on a non-disposable database name, with `NODE_ENV=production`, with a production-like `--allow-db`; an unreachable database is an error, never a success |
| A1–A2 apply | six migrations (TW-006, BD-32, TW-005, TW-023, TW-022, TW-021) `APPLIED_VERIFIED` in order; pre-existing rows unchanged; one history row each with checksum = sha256(migration.sql), equal to `prisma migrate resolve --applied`; evidence steps recorded |
| I1 idempotency | second run: `ALREADY_APPLIED_VERIFIED`, nothing changes |
| C1–C5 constraints | mute half-set / blank / > 500 refused; interval lists ascending / duplicate / 0 / 366 / seven values / NULL element refused, valid lists accepted; outbox WEEKEND without `notBefore`, unknown class, claim without token refused; ledger duplicate key refused (23505), unknown channel refused (23514), same key on another channel accepted; **20 concurrent emitters of one reminder key: exactly one wins** |
| X3–X15 conflicts | an object under an expected name with another shape: preflight blocks and nothing changes; with the preflight bypassed the migration itself refuses (APPLY_FAILED / VERIFY_FAILED) and rolls back catalog, rows and history; an outbox row with an unknown status blocks TW-021 |
| V1, D1, L1, M1, H1, X14 guards | rewritten migration file refused; drifted catalog refused; second executor locked out; missing manifest entry refused; missing history table refused; verification failure rolls back |
| R0–R4 recovery | guarded down scripts refuse without maintenance confirmation and whenever their data exists (a muted document, a type override, a deferred or claimed outbox row, a non-empty ledger); with neutral data they remove the objects and history; re-apply gives the same catalog |
| P1 `db push` shape | the same expected catalogs are reached from a `db push` base; pre-existing rows (including an outbox row) unchanged |
| K1 start-up | no application source references the executor (never run at start-up); the boot DDL creates no Phase 5 object |

## 3. Phase 4 validation re-run (102 / 102)

The Phase 4 validation (`52`) was re-run with the Phase 5 code: upgrade in both shapes, idempotency, recovery (including the REV-064 guarded BD-32 recovery), conflicts, concurrency, the BD-32 backfill and the clean-chain record. All 102 checks pass. Evidence: `evidence/phase5/phase4-migration-validation.json`.

## 4. Application-level validation

- The security fixture (`tw_secfix_main`) follows the repository's fresh-database recipe (`09` §2) and so carries the Phase 5 schema. The full suite and test 47 run against it (`55`). This exercises the application against the new objects. It is not migration evidence; the migration evidence is §2–§3.
- `notification_dedup_ledger` is used through raw SQL with an explicit conflict target on the unique index. An earlier draft named the index as a constraint (`ON CONFLICT ON CONSTRAINT`); Postgres refuses that for a unique index, and test 47 caught it before commit (`54` §8).

## 5. Pre-existing chain and boot DDL

- The historical migration chain still fails on an empty database at a pre-existing migration (recorded by K1, as in `52`). It was not repaired ("do not silently repair the unrelated historical migration chain").
- `prisma.service.ts` still creates `notification_email_outbox` and the `notification_preferences.preferences` column at start-up (pre-existing boot DDL). TW-021 therefore uses `CREATE TABLE IF NOT EXISTS` for the outbox, and its guarded recovery never drops the table. The boot DDL was not extended. No Phase 5 object is created at start-up and no migration runs from a start-up hook.

## 6. Proposal only: stable document-type reference (not executed)

P4-DOCUMENT-TYPE-ID asks for any further migration to be prepared as a separate proposal. Required-document configuration still stores names (`JobType.requiredDocuments String[]`, stage configuration). A future migration could add id-based columns and a reported, reversible backfill (name → id; unresolvable names listed, never guessed). It is **not** authorized ("The stable document-type-reference migration is NOT included in this authorization"). Phase 5 resolves names at read time and reports unresolvable names (`54` §2.5).

## 7. Production prerequisites (not authorized)

1. A separate authorization for each production migration.
2. A preflight on the production database (executor preflight: conflicting objects, outbox rows with unknown status).
3. Apply TW-023 → TW-022 → TW-021 with the guarded executor, outside start-up.
4. Ledger catch-up: one possible repeat reminder per document at the current interval on the first scan (`56` §6). A ledger backfill would need its own authorization.
5. Rollback: roll forward. The down scripts are for local recovery and refuse whenever data depends on the new objects.
