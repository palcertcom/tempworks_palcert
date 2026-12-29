# 65 — Phase 6 Migration Validation (local only)

| Field | Value |
|---|---|
| Authorization | Phase 6 — Authorized Final Functional Development and Notification Reliability Completion, CONDITIONAL GO, 2026-12-05 (`66`). Categories: **P6-NOTIFICATION-SCHEMA** (`saas_twp6_1`), **P6-DOCUMENT-TYPE-SCHEMA** (`saas_twp6_2`), **P6-SCHEMA** (`saas_twp6_3`, `saas_twp6_4`, `saas_twp6_5`). Local implementation and validation on synthetic data only |
| Baseline | `799b3cc0f273c727c1d33df9fffcea7adfadd029` (the reviewed head before Phase 6) |
| Migrations | `saas_twp6_1_notification_reliability` (`812bafb`), `saas_twp6_2_document_requirement_refs` (`db16740`), `saas_twp6_3_note_reminders` (`6f17b69`), `saas_twp6_4_appointments` (`a945fee`), `saas_twp6_5_financial_batches` (`ddd73c4`). Each folder under `backend/prisma/migrations/` holds `migration.sql` and a guarded `migration.down.sql` |
| Tools | Guarded executor `backend/scripts/saas/migrate/guarded-executor.mjs` (REV-065; **code unchanged since the baseline**); `manifest.mjs` (five Phase 6 entries added); `expected/*.json` (five Phase 6 catalogs added); `executor-selftest.mjs` (extended to Phase 6). Phase 6 data step for P6-2: `backend/scripts/saas/document-type-refs/reconcile.mjs` |
| Result | Executor self-test **157 / 157 PASS** (final run, report time 2026-12-05T12:31:58Z). Security fixture Mode B: all five folder migrations executed and recorded, `prisma migrate deploy` and a real server boot succeeded |
| Environment | Self-test: scratch PostgreSQL 16 on loopback (port 54600), disposable `p5_val_*` databases, all dropped at the end. Security fixture: dedicated PostgreSQL 16.15 on 127.0.0.1:54329, databases `tw_secfix_*`. Every row is synthetic |
| Not done | No production database was contacted. No production migration, backfill, reconciliation or permission synchronization was run, and **none is authorized**. A local pass is not authorization to run anything in production |

**Statements required by the authorization**

- **Previously applied migrations were not rewritten.** Phase 6 only adds files under `backend/prisma/migrations/` (§1.6).
- **No migration runs from a start-up hook.** Self-test checks `K1 no application source references the executor (never run at start-up)` and `K1 the boot DDL does not create any Phase 5 or Phase 6 object` pass (§1.5).
- **`prisma db push` is not the sole evidence.** The primary evidence applies `migration.sql` to a pre-Phase-4 base built from git revision `3802023`. The Prisma-generated shape is a second base that must reach the same catalog (§1.8, §8).
- **Recovery never removes confidentiality protections, financial history, reminder identities or required audit records.** Every guarded down script refuses while its data exists (§13).
- **No production migrations or backfills were executed, and none is authorized.**
- **All data is synthetic.**

**Evidence files.** The run outputs cited below are in the session scratchpad. They are not committed to the repository:

| File | Content |
|---|---|
| `<scratch>/p6/selftest-final.log`, `.json` | Final executor self-test: 157 passed, 0 failed |
| `<scratch>/p6/selftest-E.log`, `.json` | Earlier `--capture` run: 158 passed. The extra check is `CAPTURE expected catalogs written from a raw apply on the pre-Phase-4 base`. Otherwise the check list is identical to the final run |
| `<scratch>/p6/exp-before.md5` | MD5 of the nine expected catalogs that existed before the capture run |
| `<scratch>/p6/suite-final.log` | Security runner log: fixture build (Modes A, B, C) and suite outcome |
| `<scratch>/p6/recon_seed.sql`, `recon_report.json`, `recon_apply1.json`, `recon_apply2.json`, `recon_h0` | P6-2 reconciliation on the scratch database `tw_local_p6r` |

The migration files have not changed since 2026-12-05 12:05:58 UTC (`ddd73c4`, the last commit that touches them). The final self-test and the cited suite run are later (12:32 UTC), so they ran against the migration files described here.

---

## 1. Rules all five follow

### 1.1 Additive only

- `git diff --numstat 799b3cc -- backend/prisma/schema.prisma` reports **330 added lines and 0 removed lines**.
- The migrations create **nine new tables**:
  - `notification_digest_runs`, `notification_digest_items`, `notification_subject_ledger`;
  - `document_requirement_refs`;
  - `profile_note_reminders`, `profile_note_reminder_events`;
  - `appointments`, `appointment_events`;
  - `financial_batches`.
- They add **one new column to an existing table**: `financial_records."batchId"` (nullable TEXT, with an index and a foreign key).
- No existing column, index, constraint, enum value or row is changed or removed.
- No enum type is created. Every state is TEXT with a CHECK constraint.

### 1.2 Idempotent

Objects are created with `CREATE TABLE IF NOT EXISTS`, `CREATE [UNIQUE] INDEX IF NOT EXISTS` and `ADD COLUMN IF NOT EXISTS`. Constraints are added in `DO` blocks guarded by `IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = …)`.

### 1.3 One transaction

- Each `migration.sql` has exactly one top-level `BEGIN;` and ends with `COMMIT;`.
- The executor refuses any other shape (`UNSUPPORTED_MIGRATION_SHAPE`). It runs the body inside **its own** transaction, so it can verify before it commits.

### 1.4 Self-verifying (partly)

A final `DO` block raises an exception when the result has the wrong shape. The exception rolls the whole migration back. The blocks check less than the executor does:

| Migration | Its own final check |
|---|---|
| P6-1 | Definitions of `notification_digest_runs_one_running`, `notification_subject_ledger_key` and `notification_digest_items_ledgerId_key`; no unexpected column on the three tables |
| P6-2 | Definitions of the two unique indexes; exactly 4 named foreign keys; `documentTypeId` FK is `ON DELETE RESTRICT` |
| P6-3 | 5 named `ON DELETE RESTRICT` FKs; 2 named CHECKs exist; 5 named indexes exist |
| P6-4 | 6 named `ON DELETE RESTRICT` FKs; 2 named CHECKs exist; 7 named indexes exist |
| P6-5 | 3 named `ON DELETE RESTRICT` FKs; 1 named CHECK exists; 3 named indexes exist; `batchId` is nullable TEXT |

None of the blocks compares a CHECK **definition**. §7.3 shows the consequence (scenario X23).

### 1.5 No data written; never run at start-up

- No migration inserts, updates or deletes a row.
- Two self-test checks cover start-up:
  - `K1 no application source references the executor (never run at start-up)`: a grep of `backend/src` for the executor finds nothing.
  - `K1 the boot DDL does not create any Phase 5 or Phase 6 object`: `prisma.service.ts` contains none of the Phase 6 object names.
- `git diff 799b3cc -- backend/src/prisma/ backend/src/main.ts` is empty. The pre-existing boot DDL (`healAdditiveDrift`) was not extended.

### 1.6 Previously applied migrations not rewritten

- `git diff --name-status 799b3cc -- backend/prisma/migrations` lists only **added** files, all in the five `saas_twp6_*` folders. No earlier migration file was edited.
- Each `saas_twp6_*` folder appears in exactly one commit. No migration file was edited after it was first committed.
- The capture run rewrote every expected catalog from a raw apply. Afterwards, the nine catalogs that already existed had the **same MD5 as before the capture** (`exp-before.md5`: P4 ×3, P5 ×3, P6-1, P6-2, P6-3). The Phase 4 and Phase 5 catalogs are unchanged relative to the baseline.
- The executor refuses an applied migration whose file changed: `V1 an applied migration whose file no longer matches the recorded checksum is refused (MIGRATION_REWRITTEN)`.

### 1.7 Order and dependencies

- **Executor order** (`ALL` in the self-test): P4 → P5 → `saas_twp6_1` → `saas_twp6_2` → `saas_twp6_3` → `saas_twp6_4` → `saas_twp6_5`.
- **Hard dependency.** P6-1 has a foreign key to `notification_dedup_ledger`, which TW-021 (Phase 5) creates. Its preflight reports `DEPENDENCY_MISSING` when that table is absent.
- **Application-level dependency.** P6-3 and P6-4 depend on P6-1: their reminders use `notification_subject_ledger`, whose CHECK already lists `NOTE_REMINDER` and `APPOINTMENT_REMINDER`. No foreign key expresses this dependency.
- **Recovery order.** Recover in reverse order (§12).

### 1.8 What the Prisma schema cannot express

Some objects exist only through the migrations:
- all nine CHECK constraints;
- the two partial unique indexes, `notification_digest_runs_one_running` (`WHERE status = 'RUNNING'`) and `appointments_idempotency_key` (`WHERE "idempotencyKey" IS NOT NULL`).

A database built only with `prisma db push` would lack them. That is one reason why `db push` is not accepted as evidence.

Scenario P1 starts from the shape Prisma generates for the current schema (`prisma migrate diff --from-empty`, used as the `db push` shape). It shows that applying the migrations on that shape reaches **the same expected catalogs** as on the pre-Phase-4 base. Therefore Prisma's generated table, index and foreign-key definitions match the migrations exactly.

---

## 2. `saas_twp6_1_notification_reliability` (P6-NOTIFICATION-SCHEMA)

### 2.1 Approved scope

The migration's header quotes the authorization: "the limited changes needed to persist the state of the daily e-mail run and prevent its duplication, apply the de-duplication ledger to contract reminders and Workflow deadlines, and manage recovery after a worker stops. Local testing only."

| Authorized item | Object(s) |
|---|---|
| Durable digest execution | `notification_digest_runs` (one row per scheduled slot, phase, counters, timestamps) |
| Resumable recipient delivery | `notification_digest_items` (delivery state per logical e-mail reminder); `scanCursor`, `flushCursor` on the run |
| Multi-instance duplicate prevention | UNIQUE `notification_digest_runs_slotKey_key`; partial UNIQUE `notification_digest_runs_one_running`; UNIQUE `notification_digest_items_ledgerId_key` |
| Contract reminder identity | `notification_subject_ledger`, `subjectType = 'CONTRACT'` |
| Workflow deadline identity | `notification_subject_ledger`, `subjectType = 'WORKFLOW_PROGRESS'` |
| Worker claim and recovery metadata | `claimToken`, `claimedAt`, `leaseUntil`, `attemptCount`, `lastError`, `startedAt`, `completedAt` on the run |

The subject ledger also admits `NOTE_REMINDER` and `APPOINTMENT_REMINDER`. The migration comment states that P6-SCHEMA authorizes this identity ("their identity is authorized by P6-SCHEMA item 4 and lives in this shared ledger").

### 2.2 Objects and justification

| Object | Definition | Justification |
|---|---|---|
| Table `notification_digest_runs` (17 columns) | `slotKey` (`SCHEDULED:<Bratislava date>`), `scheduledFor`, `eligibleAt`, `status` (default `PENDING`), `phase` (default `SCAN`), cursors, claim fields, `attemptCount`, `counters` JSONB, `lastError`, timestamps | One durable row per scheduled digest. A crashed run resumes where it stopped (`62` §3) |
| UNIQUE index `notification_digest_runs_slotKey_key` | (`slotKey`) | Two instances whose cron fires together create **one** run |
| Index `notification_digest_runs_status_eligibleAt_idx` | (`status`, `eligibleAt`) | Lookup of due runs by state and eligibility |
| Partial UNIQUE index `notification_digest_runs_one_running` | (`status`) `WHERE status = 'RUNNING'` | At most one `RUNNING` run in the database. A second claim gets a unique violation and is read as "nothing to claim" (`62` §3.2) |
| CHECK `notification_digest_runs_state_chk` | Known `status` and `phase` values; slot-key format; `eligibleAt >= scheduledFor`; `attemptCount >= 0`; `RUNNING` exactly when a claim token is set; claim token, `claimedAt` and `leaseUntil` set together; `COMPLETED` exactly when `phase = 'DONE'` and `completedAt` is set | The run's state machine cannot hold a contradictory state, e.g. a running run without a lease |
| Table `notification_digest_items` (14 columns) | `ledgerId`, `runId`, `tenantId`, `recipientUserId`, `documentId`, `eventType`, `intervalDays`, `expiryLifecycle`, `status` (default `PENDING`), `outboxId`, `cancelReason`, `createdAt`, `settledAt` | Delivery state of one logical e-mail reminder. An item is `SENT` only when the transport accepted the message that carried it |
| UNIQUE index `notification_digest_items_ledgerId_key` | (`ledgerId`) | Exactly one item per `EMAIL` key of `notification_dedup_ledger` |
| FK `notification_digest_items_ledgerId_fkey` | → `notification_dedup_ledger(id)` `ON DELETE RESTRICT ON UPDATE CASCADE` | An item points at a real ledger key. A ledger key with delivery state cannot be deleted |
| FK `notification_digest_items_runId_fkey` | → `notification_digest_runs(id)` `ON DELETE RESTRICT ON UPDATE CASCADE` | An item belongs to a real run. A run with items cannot be deleted |
| Index `notification_digest_items_status_recipientUserId_idx` | (`status`, `recipientUserId`) | Flush of pending items per recipient |
| Index `notification_digest_items_outboxId_idx` | (`outboxId`) | Items are matched to their outbox message (`reconcileDigestItems`, `62` §2.8) |
| Index `notification_digest_items_runId_idx` | (`runId`) | Items of a run |
| CHECK `notification_digest_items_state_chk` | Known `status` and `eventType`; `intervalDays >= 0`; `QUEUED` and `SENT` need `outboxId`; `settledAt` set exactly for `SENT`, `CANCELLED` and `FAILED`; `CANCELLED` needs `cancelReason` | Delivery outcomes are complete and explicit |
| Table `notification_subject_ledger` (11 columns) | `tenantKey`, `recipientUserId`, `subjectType`, `subjectId`, `lifecycle`, `eventType`, `interval`, `channel`, `outboxId`, `createdAt` | Durable de-duplication for reminders whose subject is not a document. No document id is invented for them |
| UNIQUE index `notification_subject_ledger_key` | (`tenantKey`, `recipientUserId`, `subjectType`, `subjectId`, `lifecycle`, `eventType`, `interval`, `channel`) | One emission per logical reminder and channel. A changed date gives a new `lifecycle` and therefore a new key |
| Index `notification_subject_ledger_subjectType_subjectId_idx` | (`subjectType`, `subjectId`) | Keys of one subject, e.g. to cancel queued e-mails of a changed contract |
| CHECK `notification_subject_ledger_chk` | `channel` in (`IN_APP`, `EMAIL`); four known subject types; `interval >= 0`; non-empty `subjectId` and `lifecycle`; `outboxId` only on `EMAIL` | Same channel rule as the Phase 5 ledger. An in-app key never references an e-mail message |

No foreign key is declared on `notification_digest_items.outboxId`, `tenantId`, `recipientUserId` or `documentId`. None is declared on any `notification_subject_ledger` column either; its `subjectId` refers to one of four subject kinds, depending on `subjectType`.

### 2.3 Index and constraint definitions as stored

From `expected/saas_twp6_1_notification_reliability.json`: definitions as PostgreSQL reports them (`pg_indexes.indexdef`, `pg_get_constraintdef`). These are the values the executor compares exactly.

```text
-- table notification_digest_runs: 17 columns
notification_digest_runs_one_running: CREATE UNIQUE INDEX notification_digest_runs_one_running ON notification_digest_runs USING btree (status) WHERE (status = 'RUNNING'::text)
notification_digest_runs_pkey: CREATE UNIQUE INDEX notification_digest_runs_pkey ON notification_digest_runs USING btree (id)
notification_digest_runs_slotKey_key: CREATE UNIQUE INDEX "notification_digest_runs_slotKey_key" ON notification_digest_runs USING btree ("slotKey")
notification_digest_runs_status_eligibleAt_idx: CREATE INDEX "notification_digest_runs_status_eligibleAt_idx" ON notification_digest_runs USING btree (status, "eligibleAt")
notification_digest_runs_pkey: PRIMARY KEY (id)
notification_digest_runs_state_chk: CHECK (((status = ANY (ARRAY['PENDING'::text, 'RUNNING'::text, 'COMPLETED'::text, 'FAILED'::text])) AND (phase = ANY (ARRAY['SCAN'::text, 'FLUSH'::text, 'DONE'::text])) AND ("slotKey" ~ '^SCHEDULED:[0-9]{4}-[0-9]{2}-[0-9]{2}$'::text) AND ("eligibleAt" >= "scheduledFor") AND ("attemptCount" >= 0) AND ((status = 'RUNNING'::text) = ("claimToken" IS NOT NULL)) AND (("claimToken" IS NULL) = ("claimedAt" IS NULL)) AND (("claimToken" IS NULL) = ("leaseUntil" IS NULL)) AND ((status = 'COMPLETED'::text) = ((phase = 'DONE'::text) AND ("completedAt" IS NOT NULL)))))
-- table notification_digest_items: 14 columns
notification_digest_items_ledgerId_key: CREATE UNIQUE INDEX "notification_digest_items_ledgerId_key" ON notification_digest_items USING btree ("ledgerId")
notification_digest_items_outboxId_idx: CREATE INDEX "notification_digest_items_outboxId_idx" ON notification_digest_items USING btree ("outboxId")
notification_digest_items_pkey: CREATE UNIQUE INDEX notification_digest_items_pkey ON notification_digest_items USING btree (id)
notification_digest_items_runId_idx: CREATE INDEX "notification_digest_items_runId_idx" ON notification_digest_items USING btree ("runId")
notification_digest_items_status_recipientUserId_idx: CREATE INDEX "notification_digest_items_status_recipientUserId_idx" ON notification_digest_items USING btree (status, "recipientUserId")
notification_digest_items_ledgerId_fkey: FOREIGN KEY ("ledgerId") REFERENCES notification_dedup_ledger(id) ON UPDATE CASCADE ON DELETE RESTRICT
notification_digest_items_pkey: PRIMARY KEY (id)
notification_digest_items_runId_fkey: FOREIGN KEY ("runId") REFERENCES notification_digest_runs(id) ON UPDATE CASCADE ON DELETE RESTRICT
notification_digest_items_state_chk: CHECK (((status = ANY (ARRAY['PENDING'::text, 'QUEUED'::text, 'SENT'::text, 'CANCELLED'::text, 'FAILED'::text])) AND ("eventType" = ANY (ARRAY['DOCUMENT_EXPIRING_SOON'::text, 'DOCUMENT_EXPIRED'::text, 'DOCUMENT_REJECTED'::text])) AND ("intervalDays" >= 0) AND ((status <> ALL (ARRAY['QUEUED'::text, 'SENT'::text])) OR ("outboxId" IS NOT NULL)) AND ((status = ANY (ARRAY['SENT'::text, 'CANCELLED'::text, 'FAILED'::text])) = ("settledAt" IS NOT NULL)) AND ((status <> 'CANCELLED'::text) OR ("cancelReason" IS NOT NULL))))
-- table notification_subject_ledger: 11 columns
notification_subject_ledger_key: CREATE UNIQUE INDEX notification_subject_ledger_key ON notification_subject_ledger USING btree ("tenantKey", "recipientUserId", "subjectType", "subjectId", lifecycle, "eventType", "interval", channel)
notification_subject_ledger_pkey: CREATE UNIQUE INDEX notification_subject_ledger_pkey ON notification_subject_ledger USING btree (id)
notification_subject_ledger_subjectType_subjectId_idx: CREATE INDEX "notification_subject_ledger_subjectType_subjectId_idx" ON notification_subject_ledger USING btree ("subjectType", "subjectId")
notification_subject_ledger_chk: CHECK (((channel = ANY (ARRAY['IN_APP'::text, 'EMAIL'::text])) AND ("subjectType" = ANY (ARRAY['CONTRACT'::text, 'WORKFLOW_PROGRESS'::text, 'NOTE_REMINDER'::text, 'APPOINTMENT_REMINDER'::text])) AND ("interval" >= 0) AND (length("subjectId") > 0) AND (length(lifecycle) > 0) AND (("outboxId" IS NULL) OR (channel = 'EMAIL'::text))))
notification_subject_ledger_pkey: PRIMARY KEY (id)
```

### 2.4 Prisma schema diff

Back-relation fields create no database object.

```diff
 model NotificationDedupLedger {
   …
+  /// Phase 6: the delivery state of an EMAIL key (scheduled digest).
+  digestItem NotificationDigestItem?
 }
+/// Phase 6 (REV-068 / R-4) — one durable row per scheduled document digest
+/// (slotKey 'SCHEDULED:<Bratislava date>'). `scheduledFor` is the evaluation
+/// instant, `eligibleAt` the earliest execution (Monday 08:00 for a weekend
+/// run). Claimed with claimToken / claimedAt / leaseUntil; progress is
+/// persisted (phase, cursors, counters). CHECK constraints and the partial
+/// UNIQUE index "one RUNNING run" are owned by migration
+/// saas_twp6_1_notification_reliability.
+model NotificationDigestRun {
+  id           String    @id @default(uuid())
+  slotKey      String    @unique
+  scheduledFor DateTime
+  eligibleAt   DateTime
+  status       String    @default("PENDING")
+  phase        String    @default("SCAN")
+  scanCursor   String?
+  flushCursor  String?
+  claimToken   String?
+  claimedAt    DateTime?
+  leaseUntil   DateTime?
+  attemptCount Int       @default(0)
+  counters     Json      @default("{}")
+  lastError    String?
+  createdAt    DateTime  @default(now())
+  startedAt    DateTime?
+  completedAt  DateTime?
+
+  items NotificationDigestItem[]
+
+  @@index([status, eligibleAt])
+  @@map("notification_digest_runs")
+}
+/// Phase 6 (REV-067) — delivery state of one logical e-mail reminder (one
+/// EMAIL key of the document ledger): PENDING → QUEUED (in an outbox
+/// message) → SENT / CANCELLED (reason) / FAILED.
+model NotificationDigestItem {
+  id              String    @id @default(uuid())
+  ledgerId        String    @unique
+  runId           String
+  tenantId        String
+  recipientUserId String
+  documentId      String
+  eventType       String
+  intervalDays    Int
+  expiryLifecycle String
+  status          String    @default("PENDING")
+  outboxId        String?
+  cancelReason    String?
+  createdAt       DateTime  @default(now())
+  settledAt       DateTime?
+
+  ledger NotificationDedupLedger @relation(fields: [ledgerId], references: [id], onDelete: Restrict)
+  run    NotificationDigestRun   @relation(fields: [runId], references: [id], onDelete: Restrict)
+
+  @@index([status, recipientUserId])
+  @@index([outboxId])
+  @@index([runId])
+  @@map("notification_digest_items")
+}
+/// Phase 6 (R-3, TW-019, TW-020) — durable de-duplication for reminders whose
+/// subject is not a document: CONTRACT (employee contract end date),
+/// WORKFLOW_PROGRESS (stage deadline), NOTE_REMINDER, APPOINTMENT_REMINDER.
+/// `lifecycle` is the subject's date / instant (a changed date is a new
+/// lifecycle); `interval` is the reminder tier in the subject's unit (days
+/// for contracts, hours for workflow deadlines, 0 for a one-off reminder).
+model NotificationSubjectLedger {
+  id              String   @id @default(uuid())
+  tenantKey       String
+  recipientUserId String
+  subjectType     String
+  subjectId       String
+  lifecycle       String
+  eventType       String
+  interval        Int
+  channel         String
+  outboxId        String?
+  createdAt       DateTime @default(now())
+
+  @@unique([tenantKey, recipientUserId, subjectType, subjectId, lifecycle, eventType, interval, channel], map: "notification_subject_ledger_key")
+  @@index([subjectType, subjectId])
+  @@map("notification_subject_ledger")
+}
```

### 2.5 `migration.sql` (verbatim)

```sql
-- Phase 6 Package A — notification reliability (REV-066 .. REV-070, R-3, R-4).
--
-- Authorized scope (P6-NOTIFICATION-SCHEMA): "the limited changes needed to
-- persist the state of the daily e-mail run and prevent its duplication,
-- apply the de-duplication ledger to contract reminders and Workflow
-- deadlines, and manage recovery after a worker stops. Local testing only."
--
-- Nothing existing is altered: the Phase 5 outbox and document ledger
-- (saas_tw021_notification_delivery_controls) are reused as they are.
--
-- 1. notification_digest_runs (new) — one DURABLE row per scheduled digest
--    (slotKey 'SCHEDULED:<Bratislava date>', UNIQUE: two instances whose
--    cron fires together create one run). scheduledFor is the evaluation
--    instant (the original schedule, kept across a weekend deferral);
--    eligibleAt is the earliest execution (Monday 08:00 Europe/Bratislava
--    for a weekend run). The run is CLAIMED (claimToken / claimedAt /
--    leaseUntil) — at most one RUNNING run at a time (partial UNIQUE index)
--    — and its progress is persisted (phase SCAN → FLUSH → DONE, scanCursor,
--    flushCursor, counters), so a crashed run resumes where it stopped and a
--    worker whose lease was recovered can no longer write to it.
-- 2. notification_digest_items (new) — the DELIVERY STATE of one logical
--    e-mail reminder (one EMAIL key of notification_dedup_ledger, UNIQUE
--    ledgerId): PENDING (created) → QUEUED (in an outbox message) → SENT /
--    CANCELLED (with reason) / FAILED. A reminder is SENT only when the
--    transport accepted the message that carried it.
-- 3. notification_subject_ledger (new) — the same durable de-duplication as
--    notification_dedup_ledger for reminders whose subject is not a
--    document: CONTRACT (employee contract end date), WORKFLOW_PROGRESS
--    (stage deadline), NOTE_REMINDER and APPOINTMENT_REMINDER (TW-019 /
--    TW-020; their identity is authorized by P6-SCHEMA item 4 and lives in
--    this shared ledger). No document id is ever invented for them.
--
-- Additive only; idempotent; one transaction; verifies its objects. Never
-- run at start-up.
BEGIN;

CREATE TABLE IF NOT EXISTS "notification_digest_runs" (
    "id" TEXT NOT NULL,
    "slotKey" TEXT NOT NULL,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "eligibleAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "phase" TEXT NOT NULL DEFAULT 'SCAN',
    "scanCursor" TEXT,
    "flushCursor" TEXT,
    "claimToken" TEXT,
    "claimedAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "counters" JSONB NOT NULL DEFAULT '{}',
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "notification_digest_runs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "notification_digest_runs_slotKey_key" ON "notification_digest_runs"("slotKey");
CREATE INDEX IF NOT EXISTS "notification_digest_runs_status_eligibleAt_idx" ON "notification_digest_runs"("status", "eligibleAt");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_digest_runs_one_running" ON "notification_digest_runs"("status") WHERE "status" = 'RUNNING';

CREATE TABLE IF NOT EXISTS "notification_digest_items" (
    "id" TEXT NOT NULL,
    "ledgerId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "recipientUserId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "intervalDays" INTEGER NOT NULL,
    "expiryLifecycle" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "outboxId" TEXT,
    "cancelReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "notification_digest_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "notification_digest_items_ledgerId_key" ON "notification_digest_items"("ledgerId");
CREATE INDEX IF NOT EXISTS "notification_digest_items_status_recipientUserId_idx" ON "notification_digest_items"("status", "recipientUserId");
CREATE INDEX IF NOT EXISTS "notification_digest_items_outboxId_idx" ON "notification_digest_items"("outboxId");
CREATE INDEX IF NOT EXISTS "notification_digest_items_runId_idx" ON "notification_digest_items"("runId");

CREATE TABLE IF NOT EXISTS "notification_subject_ledger" (
    "id" TEXT NOT NULL,
    "tenantKey" TEXT NOT NULL,
    "recipientUserId" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "lifecycle" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "interval" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "outboxId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_subject_ledger_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "notification_subject_ledger_key" ON "notification_subject_ledger"("tenantKey", "recipientUserId", "subjectType", "subjectId", "lifecycle", "eventType", "interval", "channel");
CREATE INDEX IF NOT EXISTS "notification_subject_ledger_subjectType_subjectId_idx" ON "notification_subject_ledger"("subjectType", "subjectId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_digest_runs_state_chk') THEN
    ALTER TABLE "notification_digest_runs" ADD CONSTRAINT "notification_digest_runs_state_chk" CHECK (
      "status" IN ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED')
      AND "phase" IN ('SCAN', 'FLUSH', 'DONE')
      AND "slotKey" ~ '^SCHEDULED:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND "eligibleAt" >= "scheduledFor"
      AND "attemptCount" >= 0
      AND (("status" = 'RUNNING') = ("claimToken" IS NOT NULL))
      AND (("claimToken" IS NULL) = ("claimedAt" IS NULL))
      AND (("claimToken" IS NULL) = ("leaseUntil" IS NULL))
      AND (("status" = 'COMPLETED') = ("phase" = 'DONE' AND "completedAt" IS NOT NULL)));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_digest_items_state_chk') THEN
    ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_state_chk" CHECK (
      "status" IN ('PENDING', 'QUEUED', 'SENT', 'CANCELLED', 'FAILED')
      AND "eventType" IN ('DOCUMENT_EXPIRING_SOON', 'DOCUMENT_EXPIRED', 'DOCUMENT_REJECTED')
      AND "intervalDays" >= 0
      AND ("status" NOT IN ('QUEUED', 'SENT') OR "outboxId" IS NOT NULL)
      AND (("status" IN ('SENT', 'CANCELLED', 'FAILED')) = ("settledAt" IS NOT NULL))
      AND ("status" <> 'CANCELLED' OR "cancelReason" IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_digest_items_ledgerId_fkey') THEN
    ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_ledgerId_fkey"
      FOREIGN KEY ("ledgerId") REFERENCES "notification_dedup_ledger"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_digest_items_runId_fkey') THEN
    ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_runId_fkey"
      FOREIGN KEY ("runId") REFERENCES "notification_digest_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_subject_ledger_chk') THEN
    ALTER TABLE "notification_subject_ledger" ADD CONSTRAINT "notification_subject_ledger_chk" CHECK (
      "channel" IN ('IN_APP', 'EMAIL')
      AND "subjectType" IN ('CONTRACT', 'WORKFLOW_PROGRESS', 'NOTE_REMINDER', 'APPOINTMENT_REMINDER')
      AND "interval" >= 0
      AND length("subjectId") > 0 AND length("lifecycle") > 0
      AND ("outboxId" IS NULL OR "channel" = 'EMAIL'));
  END IF;
END $$;

DO $$
DECLARE bad text; def text;
BEGIN
  SELECT indexdef INTO def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'notification_digest_runs_one_running';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' OR def NOT LIKE '%WHERE (status = ''RUNNING''::text)%' THEN
    RAISE EXCEPTION 'P6-1: notification_digest_runs_one_running has another definition: %', def;
  END IF;
  SELECT indexdef INTO def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'notification_subject_ledger_key';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' OR regexp_replace(def, '^.* USING btree ', '') <> '("tenantKey", "recipientUserId", "subjectType", "subjectId", lifecycle, "eventType", "interval", channel)' THEN
    RAISE EXCEPTION 'P6-1: notification_subject_ledger_key has another definition: %', def;
  END IF;
  SELECT indexdef INTO def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'notification_digest_items_ledgerId_key';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' THEN
    RAISE EXCEPTION 'P6-1: notification_digest_items_ledgerId_key missing or not unique: %', def;
  END IF;
  SELECT string_agg(table_name || '.' || column_name, ', ') INTO bad FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND ((table_name = 'notification_digest_runs' AND column_name NOT IN ('id', 'slotKey', 'scheduledFor', 'eligibleAt', 'status', 'phase', 'scanCursor', 'flushCursor', 'claimToken', 'claimedAt', 'leaseUntil', 'attemptCount', 'counters', 'lastError', 'createdAt', 'startedAt', 'completedAt'))
       OR (table_name = 'notification_digest_items' AND column_name NOT IN ('id', 'ledgerId', 'runId', 'tenantId', 'recipientUserId', 'documentId', 'eventType', 'intervalDays', 'expiryLifecycle', 'status', 'outboxId', 'cancelReason', 'createdAt', 'settledAt'))
       OR (table_name = 'notification_subject_ledger' AND column_name NOT IN ('id', 'tenantKey', 'recipientUserId', 'subjectType', 'subjectId', 'lifecycle', 'eventType', 'interval', 'channel', 'outboxId', 'createdAt')));
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'P6-1: unexpected columns: %', bad; END IF;
END $$;

COMMIT;
```

### 2.6 `migration.down.sql` (verbatim)

```sql
-- Phase 6 — GUARDED recovery script for saas_twp6_1_notification_reliability.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_twp6_1_notification_reliability';
-- and nothing depends on the new objects:
--   * no digest run exists (dropping them would lose a pending weekend
--     deferral or the progress of a run, and the next instance would
--     schedule it again);
--   * no digest item exists (dropping them would lose which e-mail
--     reminders were sent, queued or cancelled);
--   * the subject ledger is empty (dropping it would re-send every contract
--     / workflow / note / appointment reminder already sent).
-- Roll forward instead. The Phase 5 outbox and document ledger are not
-- touched. Run without psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_twp6_1_notification_reliability' THEN
    RAISE EXCEPTION 'P6_1_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF to_regclass('notification_digest_runs') IS NOT NULL AND EXISTS (SELECT 1 FROM "notification_digest_runs") THEN
    RAISE EXCEPTION 'P6_1_RECOVERY_REFUSED: digest runs recorded; roll forward instead';
  END IF;
  IF to_regclass('notification_digest_items') IS NOT NULL AND EXISTS (SELECT 1 FROM "notification_digest_items") THEN
    RAISE EXCEPTION 'P6_1_RECOVERY_REFUSED: digest delivery state recorded; roll forward instead';
  END IF;
  IF to_regclass('notification_subject_ledger') IS NOT NULL AND EXISTS (SELECT 1 FROM "notification_subject_ledger") THEN
    RAISE EXCEPTION 'P6_1_RECOVERY_REFUSED: subject ledger not empty; roll forward instead';
  END IF;
END $$;
DROP TABLE IF EXISTS "notification_digest_items";
DROP TABLE IF EXISTS "notification_digest_runs";
DROP TABLE IF EXISTS "notification_subject_ledger";
COMMIT;
```

### 2.7 Existing-data compatibility

- **No existing table is altered.** The Phase 5 outbox and `notification_dedup_ledger` are reused as they are (manifest `touches: []`).
- **New FK into existing data.** The only link to existing data is `notification_digest_items.ledgerId` → `notification_dedup_ledger`. Existing ledger rows are not changed. A ledger row that an item references can no longer be deleted (`C6 ledger row referenced by a digest item cannot be deleted (23503)`).
- **Empty start.** All three tables start empty.
- **Pre-ledger reminders.** `legacyNotificationExists()` treats an in-app contract or workflow-deadline notification written by the pre-ledger code as already delivered (`62` §4). For contracts, `P6-SUBJECT-CONTRACT-01` covers this ("a pre-ledger notification is honoured").

### 2.8 Validation evidence

| Kind | Self-test check (verbatim) |
|---|---|
| Constraints | `C6 digest run: well-formed PENDING run accepted; same slot refused (23505)` · `C6 digest run: malformed slot key refused (23514)` · `C6 digest run: eligibleAt before scheduledFor refused (23514)` · `C6 digest run: RUNNING without a claim refused (23514)` · `C6 digest run: COMPLETED without phase DONE refused (23514)` · `C6 digest run: one RUNNING accepted, a second RUNNING refused by the partial unique index (23505)` · `C6 digest item: QUEUED without an outbox row refused (23514)` · `C6 digest item: CANCELLED without a reason refused (23514)` · `C6 digest item: unknown ledger key refused (FK 23503)` · `C6 digest item: one per ledger key (23505)` · `C6 ledger row referenced by a digest item cannot be deleted (23503)` · `C6 subject ledger: first key accepted, duplicate refused (23505), unknown subject type refused (23514)` · `C6 subject ledger: outboxId on an IN_APP row refused (23514)` |
| Concurrency | `C7 20 concurrent emitters of one subject reminder key: exactly one wins` · `C7 10 concurrent claims of different runs: exactly one RUNNING` |
| Conflicts | `X16 saas_twp6_1_notification_reliability: preflight blocks (OBJECT_EXISTS_WITH_OTHER_DEFINITION) and nothing changes`; same scenario with the preflight bypassed: `… still refused (APPLY_FAILED) and rolled back — catalog, rows and history unchanged`. X16 = a `notification_digest_runs` table with an extra column. X17 = a two-column `notification_subject_ledger` with a unique index named `notification_subject_ledger_key` on (`tenantKey`) only. Both X17 checks pass the same way (`APPLY_FAILED` when bypassed) |
| Recovery | `R2 saas_twp6_1_notification_reliability: recovery with its data present is refused by the script and changes nothing` (twice: a digest run present → `P6_1_RECOVERY_REFUSED: digest runs recorded; roll forward instead`; a subject-ledger row present → `P6_1_RECOVERY_REFUSED: subject ledger not empty; roll forward instead`) · `R3 saas_twp6_1_notification_reliability: recovered with neutral data (objects gone, history rolled back)` |

The cross-cutting checks A1, I1, R0, R4, P1 and K1 cover this migration too (§8). Application tests are listed in §9.3.

---

## 3. `saas_twp6_2_document_requirement_refs` (P6-DOCUMENT-TYPE-SCHEMA)

### 3.1 Approved scope

The migration's header quotes the authorization: "allow a data-model change to support documentTypeId as a permanent reference in the mandatory-document settings, preserving the historical values and reporting conflicts and unknown names. Migration and testing on local synthetic data only." It completes P4-DOCUMENT-TYPE-ID, which Phase 5 left as a proposal (`57` §6).

| Authorized item | How |
|---|---|
| Stable `documentTypeId` references | `document_requirement_refs.documentTypeId` → `document_types(id)` |
| Relations and constraints | Four foreign keys, two unique indexes, one CHECK |
| Compatibility with historical name-based configuration | The three name-list columns are **not altered** (`job_types.requiredDocuments` text[], `job_ads.requiredDocuments` JSON text, `stage_templates.requirementsDocuments` text[]). A reference row keeps the original entry in `legacyValue`. Sources without references keep the Phase 4/5 name rules |
| Reconciliation | `reconcile.mjs`: a read-only report and an idempotent local apply (§9.4). **No data is written by the migration** |

`workflow_stage_required_docs` already referenced document types by id. It is unchanged.

### 3.2 Objects and justification

| Object | Definition | Justification |
|---|---|---|
| Table `document_requirement_refs` (14 columns) | `sourceKind`, `sourceId`, `jobTypeId`, `jobAdId`, `stageTemplateId`, `documentTypeId`, `resolution`, `unresolvedKey`, `legacyValue`, `origin`, `position` (default 0), `createdById`, `createdAt` | One row per configured requirement of one source. Renaming or translating a type no longer changes a requirement |
| UNIQUE index `document_requirement_refs_source_type_key` | (`sourceKind`, `sourceId`, `documentTypeId`) | A type is required at most once per source |
| UNIQUE index `document_requirement_refs_source_unresolved_key` | (`sourceKind`, `sourceId`, `unresolvedKey`) | One unresolved row per legacy value and source; makes the reconciliation idempotent. PostgreSQL treats NULLs as distinct, so each unique index constrains only its own kind of row (resolved rows have `unresolvedKey` NULL; unresolved rows have `documentTypeId` NULL) |
| Index `document_requirement_refs_documentTypeId_idx` | (`documentTypeId`) | References of one type (deletion check, resolution) |
| CHECK `document_requirement_refs_chk` | `sourceKind` in (`JOB_TYPE`, `JOB_AD`, `STAGE_TEMPLATE`); exactly one source column set, and it matches `sourceKind` and equals `sourceId`; `resolution` in (`RESOLVED`, `TYPE_DELETED`, `UNRESOLVED`, `AMBIGUOUS`, `MALFORMED`); a type id exactly for `RESOLVED` and `TYPE_DELETED`; `unresolvedKey` exactly when there is no type id, and non-empty; `origin` in (`RECONCILIATION`, `CONFIGURATION`); a `CONFIGURATION` row is `RESOLVED` without `legacyValue`; a `RECONCILIATION` row has a `legacyValue`; `position >= 0` | An unresolved entry stays visible and fails closed. Provenance is mandatory for reconciled rows and absent for rows configured by id |
| FKs `…_jobTypeId_fkey`, `…_jobAdId_fkey`, `…_stageTemplateId_fkey` | → `job_types`, `job_ads`, `stage_templates` `ON DELETE CASCADE ON UPDATE CASCADE` | A reference belongs to its source row and goes with it |
| FK `document_requirement_refs_documentTypeId_fkey` | → `document_types(id)` `ON DELETE RESTRICT ON UPDATE CASCADE` | A referenced type cannot be hard-deleted. Soft deletion is detected at resolution time (`TYPE_DELETED`, fails closed) |

### 3.3 Index and constraint definitions as stored

```text
-- table document_requirement_refs: 14 columns
document_requirement_refs_documentTypeId_idx: CREATE INDEX "document_requirement_refs_documentTypeId_idx" ON document_requirement_refs USING btree ("documentTypeId")
document_requirement_refs_pkey: CREATE UNIQUE INDEX document_requirement_refs_pkey ON document_requirement_refs USING btree (id)
document_requirement_refs_source_type_key: CREATE UNIQUE INDEX document_requirement_refs_source_type_key ON document_requirement_refs USING btree ("sourceKind", "sourceId", "documentTypeId")
document_requirement_refs_source_unresolved_key: CREATE UNIQUE INDEX document_requirement_refs_source_unresolved_key ON document_requirement_refs USING btree ("sourceKind", "sourceId", "unresolvedKey")
document_requirement_refs_chk: CHECK ((("sourceKind" = ANY (ARRAY['JOB_TYPE'::text, 'JOB_AD'::text, 'STAGE_TEMPLATE'::text])) AND (num_nonnulls("jobTypeId", "jobAdId", "stageTemplateId") = 1) AND (("sourceKind" = 'JOB_TYPE'::text) = ("jobTypeId" IS NOT NULL)) AND (("sourceKind" = 'JOB_AD'::text) = ("jobAdId" IS NOT NULL)) AND (("sourceKind" = 'STAGE_TEMPLATE'::text) = ("stageTemplateId" IS NOT NULL)) AND ("sourceId" = COALESCE("jobTypeId", "jobAdId", "stageTemplateId")) AND (resolution = ANY (ARRAY['RESOLVED'::text, 'TYPE_DELETED'::text, 'UNRESOLVED'::text, 'AMBIGUOUS'::text, 'MALFORMED'::text])) AND ((resolution = ANY (ARRAY['RESOLVED'::text, 'TYPE_DELETED'::text])) = ("documentTypeId" IS NOT NULL)) AND (("documentTypeId" IS NULL) = ("unresolvedKey" IS NOT NULL)) AND (("unresolvedKey" IS NULL) OR (length("unresolvedKey") > 0)) AND (origin = ANY (ARRAY['RECONCILIATION'::text, 'CONFIGURATION'::text])) AND ((origin = 'RECONCILIATION'::text) OR ((resolution = 'RESOLVED'::text) AND ("legacyValue" IS NULL))) AND ((origin = 'CONFIGURATION'::text) OR ("legacyValue" IS NOT NULL)) AND ("position" >= 0)))
document_requirement_refs_documentTypeId_fkey: FOREIGN KEY ("documentTypeId") REFERENCES document_types(id) ON UPDATE CASCADE ON DELETE RESTRICT
document_requirement_refs_jobAdId_fkey: FOREIGN KEY ("jobAdId") REFERENCES job_ads(id) ON UPDATE CASCADE ON DELETE CASCADE
document_requirement_refs_jobTypeId_fkey: FOREIGN KEY ("jobTypeId") REFERENCES job_types(id) ON UPDATE CASCADE ON DELETE CASCADE
document_requirement_refs_pkey: PRIMARY KEY (id)
document_requirement_refs_stageTemplateId_fkey: FOREIGN KEY ("stageTemplateId") REFERENCES stage_templates(id) ON UPDATE CASCADE ON DELETE CASCADE
```

### 3.4 Prisma schema diff

```diff
 model StageTemplate {
   …
+  /// Phase 6 (P6-DOCUMENT-TYPE-SCHEMA): stable required-document references.
+  requirementRefs   DocumentRequirementRef[]
 }
 model JobType {
   …
+  /// Phase 6 (P6-DOCUMENT-TYPE-SCHEMA): stable required-document references.
+  requirementRefs DocumentRequirementRef[]
 }
 model DocumentType {
   …
+  requirementRefs   DocumentRequirementRef[]
 }
 model JobAd {
   …
+  /// Phase 6 (P6-DOCUMENT-TYPE-SCHEMA): stable required-document references.
+  requirementRefs DocumentRequirementRef[]
 }
 /// Document types required for a workflow stage to be completed
+/// Phase 6 (P6-DOCUMENT-TYPE-SCHEMA) — a required document of a job type, a
+/// job ad or a legacy stage template, by STABLE documentTypeId (the
+/// historical name lists on those tables are kept unchanged). Reconciled
+/// legacy entries that cannot be resolved stay as rows without a
+/// documentTypeId (resolution UNRESOLVED / AMBIGUOUS / MALFORMED) and fail
+/// closed. Migration saas_twp6_2_document_requirement_refs (CHECK: one
+/// source, kind/id consistency, resolution/documentTypeId consistency).
+model DocumentRequirementRef {
+  id              String    @id @default(uuid())
+  /// JOB_TYPE | JOB_AD | STAGE_TEMPLATE
+  sourceKind      String
+  /// = jobTypeId / jobAdId / stageTemplateId (CHECK)
+  sourceId        String
+  jobTypeId       String?
+  jobAdId         String?
+  stageTemplateId String?
+  documentTypeId  String?
+  /// RESOLVED | TYPE_DELETED | UNRESOLVED | AMBIGUOUS | MALFORMED
+  resolution      String
+  /// lower-cased legacy value, set only when documentTypeId is NULL
+  unresolvedKey   String?
+  /// original configured entry (provenance); NULL when configured by id
+  legacyValue     String?
+  /// RECONCILIATION | CONFIGURATION
+  origin          String
+  position        Int       @default(0)
+  createdById     String?
+  createdAt       DateTime  @default(now())
+
+  jobType       JobType?       @relation(fields: [jobTypeId], references: [id], onDelete: Cascade)
+  jobAd         JobAd?         @relation(fields: [jobAdId], references: [id], onDelete: Cascade)
+  stageTemplate StageTemplate? @relation(fields: [stageTemplateId], references: [id], onDelete: Cascade)
+  documentType  DocumentType?  @relation(fields: [documentTypeId], references: [id], onDelete: Restrict)
+
+  @@unique([sourceKind, sourceId, documentTypeId], map: "document_requirement_refs_source_type_key")
+  @@unique([sourceKind, sourceId, unresolvedKey], map: "document_requirement_refs_source_unresolved_key")
+  @@index([documentTypeId])
+  @@map("document_requirement_refs")
+}
 model WorkflowStageRequiredDoc {
```

The new model was inserted between the existing doc comment `/// Document types required for a workflow stage to be completed` and `model WorkflowStageRequiredDoc`. That comment then preceded the new model's doc comment, so Prisma attached it to `DocumentRequirementRef` instead of `WorkflowStageRequiredDoc` (§18). **Corrected in `9fec191`**: the comment is back above `WorkflowStageRequiredDoc`. Documentation only, not the schema.

### 3.5 `migration.sql` (verbatim)

```sql
-- Phase 6 Package B — stable required-document references
-- (P6-DOCUMENT-TYPE-SCHEMA; completes P4-DOCUMENT-TYPE-ID).
--
-- Authorized scope: "allow a data-model change to support documentTypeId as
-- a permanent reference in the mandatory-document settings, preserving the
-- historical values and reporting conflicts and unknown names. Migration and
-- testing on local synthetic data only."
--
-- Workflow stages already reference document types by id
-- (workflow_stage_required_docs). Three sources still store NAMES:
--   job_types.requiredDocuments        (text[])
--   job_ads.requiredDocuments          (JSON text)
--   stage_templates.requirementsDocuments (text[], legacy pipeline)
-- They are NOT altered: their historical values stay as they are, readable
-- for reconciliation and for the screens that show names.
--
-- document_requirement_refs (new) — one row per configured requirement of
-- one of those sources:
--   * sourceKind + exactly one of jobTypeId / jobAdId / stageTemplateId
--     (foreign keys, CASCADE with the source row); sourceId repeats it so the
--     uniqueness keys are plain;
--   * documentTypeId (foreign key, RESTRICT: a referenced document type
--     cannot be hard-deleted; soft deletion is detected when resolving);
--   * resolution: RESOLVED (by id), or — for reconciled legacy entries that
--     could not be resolved — UNRESOLVED (no type), AMBIGUOUS (several types
--     match case-insensitively), TYPE_DELETED (only a deleted type matches;
--     the id is kept), MALFORMED (a job ad value that is not a JSON list of
--     strings). An unresolved row has no documentTypeId but an
--     unresolvedKey, so it stays visible and FAILS CLOSED;
--   * legacyValue: the original configured entry (provenance), NULL for a
--     requirement configured by id;
--   * origin: RECONCILIATION (local reconciliation procedure) or
--     CONFIGURATION (written by the configuration screens, always by id).
-- UNIQUE (sourceKind, sourceId, documentTypeId) and
-- UNIQUE (sourceKind, sourceId, unresolvedKey) prevent duplicate
-- requirements and make the reconciliation idempotent.
--
-- No data is written here. The read-only report and the idempotent local
-- reconciliation are scripts/saas/document-type-refs/reconcile.mjs; no
-- production backfill is authorized.
--
-- Additive only; idempotent; one transaction; verifies its objects. Never
-- run at start-up.
BEGIN;

CREATE TABLE IF NOT EXISTS "document_requirement_refs" (
    "id" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "jobTypeId" TEXT,
    "jobAdId" TEXT,
    "stageTemplateId" TEXT,
    "documentTypeId" TEXT,
    "resolution" TEXT NOT NULL,
    "unresolvedKey" TEXT,
    "legacyValue" TEXT,
    "origin" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_requirement_refs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "document_requirement_refs_source_type_key" ON "document_requirement_refs"("sourceKind", "sourceId", "documentTypeId");
CREATE UNIQUE INDEX IF NOT EXISTS "document_requirement_refs_source_unresolved_key" ON "document_requirement_refs"("sourceKind", "sourceId", "unresolvedKey");
CREATE INDEX IF NOT EXISTS "document_requirement_refs_documentTypeId_idx" ON "document_requirement_refs"("documentTypeId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_requirement_refs_chk') THEN
    ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_chk" CHECK (
      "sourceKind" IN ('JOB_TYPE', 'JOB_AD', 'STAGE_TEMPLATE')
      AND num_nonnulls("jobTypeId", "jobAdId", "stageTemplateId") = 1
      AND (("sourceKind" = 'JOB_TYPE') = ("jobTypeId" IS NOT NULL))
      AND (("sourceKind" = 'JOB_AD') = ("jobAdId" IS NOT NULL))
      AND (("sourceKind" = 'STAGE_TEMPLATE') = ("stageTemplateId" IS NOT NULL))
      AND "sourceId" = COALESCE("jobTypeId", "jobAdId", "stageTemplateId")
      AND "resolution" IN ('RESOLVED', 'TYPE_DELETED', 'UNRESOLVED', 'AMBIGUOUS', 'MALFORMED')
      AND (("resolution" IN ('RESOLVED', 'TYPE_DELETED')) = ("documentTypeId" IS NOT NULL))
      AND (("documentTypeId" IS NULL) = ("unresolvedKey" IS NOT NULL))
      AND ("unresolvedKey" IS NULL OR length("unresolvedKey") > 0)
      AND "origin" IN ('RECONCILIATION', 'CONFIGURATION')
      AND ("origin" = 'RECONCILIATION' OR ("resolution" = 'RESOLVED' AND "legacyValue" IS NULL))
      AND ("origin" = 'CONFIGURATION' OR "legacyValue" IS NOT NULL)
      AND "position" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_requirement_refs_jobTypeId_fkey') THEN
    ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_jobTypeId_fkey"
      FOREIGN KEY ("jobTypeId") REFERENCES "job_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_requirement_refs_jobAdId_fkey') THEN
    ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_jobAdId_fkey"
      FOREIGN KEY ("jobAdId") REFERENCES "job_ads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_requirement_refs_stageTemplateId_fkey') THEN
    ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_stageTemplateId_fkey"
      FOREIGN KEY ("stageTemplateId") REFERENCES "stage_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_requirement_refs_documentTypeId_fkey') THEN
    ALTER TABLE "document_requirement_refs" ADD CONSTRAINT "document_requirement_refs_documentTypeId_fkey"
      FOREIGN KEY ("documentTypeId") REFERENCES "document_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
DECLARE def text; n int;
BEGIN
  SELECT indexdef INTO def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'document_requirement_refs_source_type_key';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' OR regexp_replace(def, '^.* USING btree ', '') <> '("sourceKind", "sourceId", "documentTypeId")' THEN
    RAISE EXCEPTION 'P6-2: document_requirement_refs_source_type_key has another definition: %', def;
  END IF;
  SELECT indexdef INTO def FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'document_requirement_refs_source_unresolved_key';
  IF def IS NULL OR def NOT LIKE 'CREATE UNIQUE INDEX%' OR regexp_replace(def, '^.* USING btree ', '') <> '("sourceKind", "sourceId", "unresolvedKey")' THEN
    RAISE EXCEPTION 'P6-2: document_requirement_refs_source_unresolved_key has another definition: %', def;
  END IF;
  SELECT count(*) INTO n FROM pg_constraint WHERE conrelid = 'document_requirement_refs'::regclass AND contype = 'f'
     AND conname IN ('document_requirement_refs_jobTypeId_fkey', 'document_requirement_refs_jobAdId_fkey', 'document_requirement_refs_stageTemplateId_fkey', 'document_requirement_refs_documentTypeId_fkey');
  IF n <> 4 THEN RAISE EXCEPTION 'P6-2: expected 4 foreign keys on document_requirement_refs, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_constraint WHERE conname = 'document_requirement_refs_documentTypeId_fkey' AND confdeltype = 'r';
  IF n <> 1 THEN RAISE EXCEPTION 'P6-2: document_requirement_refs_documentTypeId_fkey must be ON DELETE RESTRICT'; END IF;
END $$;

COMMIT;
```

### 3.6 `migration.down.sql` (verbatim)

```sql
-- Phase 6 — GUARDED recovery script for saas_twp6_2_document_requirement_refs.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_twp6_2_document_requirement_refs';
-- and no requirement reference exists. Dropping references would lose the
-- stable identity of configured requirements (a later rename of a document
-- type would then break them) and the reconciliation provenance (which
-- legacy name was resolved, ambiguous or unknown). Roll forward instead.
-- The historical name lists (job_types.requiredDocuments,
-- job_ads.requiredDocuments, stage_templates.requirementsDocuments) are never
-- touched. Run without psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_twp6_2_document_requirement_refs' THEN
    RAISE EXCEPTION 'P6_2_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF to_regclass('document_requirement_refs') IS NOT NULL AND EXISTS (SELECT 1 FROM "document_requirement_refs") THEN
    RAISE EXCEPTION 'P6_2_RECOVERY_REFUSED: document requirement references present; roll forward instead';
  END IF;
END $$;
DROP TABLE IF EXISTS "document_requirement_refs";
COMMIT;
```

### 3.7 Existing-data compatibility

- **Historical values preserved.** The name lists of `job_types`, `job_ads` and `stage_templates` are not altered. They are in the manifest's `touches` list, so the executor refuses the apply if a pre-existing row of those tables (or of `document_types`) changes.
- **The table starts empty**, so no existing source is affected by the migration itself.
- **Read path.** A source without reference rows keeps the Phase 4/5 name rules at read time: `P6-DTREF-LEGACY-NAMES-01` ("a source without references keeps the name rules"; its assertion "reading never writes references").
- **Reconciliation.** It writes references only through `reconcile.mjs --apply --local-only`. It never changes a name list: the apply compares an MD5 of the three lists before and after, and rolls back on a difference.
- **Configuration writes.** A later configuration write through the API stores references by id. It also rewrites that source's name list to the current type names (assertion `NAME_LIST_IN_STEP` in `P6-DTREF-LEGACY-NAMES-01`). This is application behaviour, not migration behaviour; see §16 for its consequence for unreconciled history.

### 3.8 Validation evidence

| Kind | Self-test check (verbatim) |
|---|---|
| Constraints | `C8 refs: a requirement by id accepted; the same type twice on one source refused (23505)` · `C8 refs: the same type on another source accepted` · `C8 refs: an unresolved legacy entry accepted; reconciling it again refused (23505)` · `C8 refs: two sources on one row refused (23514)` · `C8 refs: kind / source mismatch refused (23514)` · `C8 refs: RESOLVED without a type and UNRESOLVED with a type refused (23514)` · `C8 refs: a configured (by id) row with a legacy value, and a reconciled row without one, refused (23514)` · `C8 refs: unknown resolution refused (23514)` · `C8 refs: a referenced document type cannot be hard-deleted (23503, RESTRICT)` · `C8 refs: deleting the source row removes its references (CASCADE); historical rows elsewhere kept` |
| Conflicts | `X18 saas_twp6_2_document_requirement_refs: preflight blocks (OBJECT_EXISTS_WITH_OTHER_DEFINITION) and nothing changes` and its bypass check (`APPLY_FAILED`, rolled back). X18 = a partial `document_requirement_refs` with an extra column. X19 = the full table shape, but `documentTypeId_fkey` is `ON DELETE CASCADE`. X19 is blocked by the preflight; with the preflight bypassed the migration's own RESTRICT check raises (`APPLY_FAILED`) |
| Recovery | `R2 saas_twp6_2_document_requirement_refs: recovery with its data present is refused by the script and changes nothing` (`P6_2_RECOVERY_REFUSED: document requirement references present; roll forward instead`) · `R3 saas_twp6_2_document_requirement_refs: recovered with neutral data (objects gone, history rolled back)` |
| Data preservation | `A1 pre-existing rows unchanged on their pre-existing columns`. The seeded base has a job type with `['P5 validation DT1', 'Unknown type']`, a stage template and a job ad with JSON names |

---

## 4. `saas_twp6_3_note_reminders` (P6-SCHEMA, TW-019, BD-34)

### 4.1 Approved scope

P6-SCHEMA: "note reminders" and "idempotency for the new features". BD-34: one assignee per reminder, a date and time in Europe/Bratislava, no recurrence, complete and cancel, note privacy preserved (`66` §2).

### 4.2 Objects and justification

| Object | Definition | Justification |
|---|---|---|
| Table `profile_note_reminders` (23 columns) | `noteId`, `tenantId`, `assigneeId`, `remindAt` (UTC instant), `localDate`, `localTime`, `timeZone` (default `Europe/Bratislava`), `status` (default `SCHEDULED`), `version` (default 1), `dispatchedVersion`, `deliveredAt`, `suppressedAt`, `suppressedReason`, created / updated / completed / cancelled attribution, `cancelReason` | One reminder of one unified profile note, for one assignee, at one instant. `version` is the delivery identity: a delivery queued for an older version is never sent. Rows are never deleted |
| Table `profile_note_reminder_events` (7 columns) | `reminderId`, `action`, `actorId`, `version`, `details` JSONB, `createdAt` | Append-only reminder history with the actor. It holds no note text |
| Index `profile_note_reminders_status_remindAt_idx` | (`status`, `remindAt`) | The due scan |
| Index `profile_note_reminders_noteId_idx` | (`noteId`) | Reminders of one note |
| Index `profile_note_reminders_assigneeId_status_idx` | (`assigneeId`, `status`) | Reminders of one assignee |
| Index `profile_note_reminders_tenantId_idx` | (`tenantId`) | Tenant-scoped reads |
| Index `profile_note_reminder_events_reminderId_createdAt_idx` | (`reminderId`, `createdAt`) | The history of one reminder in order |
| CHECK `profile_note_reminders_chk` | Three states; `version >= 1`; `dispatchedVersion` NULL or between 1 and `version`; `COMPLETED` exactly with `completedAt` and `completedById`; `CANCELLED` exactly with `cancelledAt` and `cancelledById`; `cancelReason` only when cancelled, at most 500 characters; `suppressedAt` and `suppressedReason` together; `localDate` `YYYY-MM-DD`; `localTime` `HH:MM`; `timeZone = 'Europe/Bratislava'` | Lifecycle and attribution are complete. Delivery never runs ahead of the version |
| CHECK `profile_note_reminder_events_chk` | `action` in the seven known actions; `version >= 1` | Only known history actions |
| FKs (all `ON DELETE RESTRICT ON UPDATE CASCADE`) | `noteId` → `profile_notes`; `tenantId` → `tenants`; `assigneeId` → `users`; `createdById` → `users`; events `reminderId` → `profile_note_reminders` | A reminder never outlives its note row (notes are only soft-deleted). The tenant and users cannot be hard-deleted under it. History cannot be orphaned |

Duplicate prevention of deliveries uses the existing `notification_subject_ledger` (P6-1): subject `NOTE_REMINDER`, lifecycle `v<version>`, interval 0. No further unique key is needed: a reminder is an ordinary row with its own identity, and the delivery identity is (reminder, version) on the ledger.

### 4.3 Index and constraint definitions as stored

```text
-- table profile_note_reminders: 23 columns
profile_note_reminders_assigneeId_status_idx: CREATE INDEX "profile_note_reminders_assigneeId_status_idx" ON profile_note_reminders USING btree ("assigneeId", status)
profile_note_reminders_noteId_idx: CREATE INDEX "profile_note_reminders_noteId_idx" ON profile_note_reminders USING btree ("noteId")
profile_note_reminders_pkey: CREATE UNIQUE INDEX profile_note_reminders_pkey ON profile_note_reminders USING btree (id)
profile_note_reminders_status_remindAt_idx: CREATE INDEX "profile_note_reminders_status_remindAt_idx" ON profile_note_reminders USING btree (status, "remindAt")
profile_note_reminders_tenantId_idx: CREATE INDEX "profile_note_reminders_tenantId_idx" ON profile_note_reminders USING btree ("tenantId")
profile_note_reminders_assigneeId_fkey: FOREIGN KEY ("assigneeId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT
profile_note_reminders_chk: CHECK (((status = ANY (ARRAY['SCHEDULED'::text, 'COMPLETED'::text, 'CANCELLED'::text])) AND (version >= 1) AND (("dispatchedVersion" IS NULL) OR (("dispatchedVersion" >= 1) AND ("dispatchedVersion" <= version))) AND ((status = 'COMPLETED'::text) = (("completedAt" IS NOT NULL) AND ("completedById" IS NOT NULL))) AND ((status = 'CANCELLED'::text) = (("cancelledAt" IS NOT NULL) AND ("cancelledById" IS NOT NULL))) AND ((status = 'CANCELLED'::text) OR ("cancelReason" IS NULL)) AND (("cancelReason" IS NULL) OR (length("cancelReason") <= 500)) AND (("suppressedAt" IS NULL) = ("suppressedReason" IS NULL)) AND ("localDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'::text) AND ("localTime" ~ '^[0-9]{2}:[0-9]{2}$'::text) AND ("timeZone" = 'Europe/Bratislava'::text)))
profile_note_reminders_createdById_fkey: FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT
profile_note_reminders_noteId_fkey: FOREIGN KEY ("noteId") REFERENCES profile_notes(id) ON UPDATE CASCADE ON DELETE RESTRICT
profile_note_reminders_pkey: PRIMARY KEY (id)
profile_note_reminders_tenantId_fkey: FOREIGN KEY ("tenantId") REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT
-- table profile_note_reminder_events: 7 columns
profile_note_reminder_events_pkey: CREATE UNIQUE INDEX profile_note_reminder_events_pkey ON profile_note_reminder_events USING btree (id)
profile_note_reminder_events_reminderId_createdAt_idx: CREATE INDEX "profile_note_reminder_events_reminderId_createdAt_idx" ON profile_note_reminder_events USING btree ("reminderId", "createdAt")
profile_note_reminder_events_chk: CHECK (((action = ANY (ARRAY['CREATED'::text, 'RESCHEDULED'::text, 'REASSIGNED'::text, 'COMPLETED'::text, 'CANCELLED'::text, 'DISPATCHED'::text, 'SUPPRESSED'::text])) AND (version >= 1)))
profile_note_reminder_events_pkey: PRIMARY KEY (id)
profile_note_reminder_events_reminderId_fkey: FOREIGN KEY ("reminderId") REFERENCES profile_note_reminders(id) ON UPDATE CASCADE ON DELETE RESTRICT
```

### 4.4 Prisma schema diff

```diff
 model User {
   …
+  /// Phase 6 (TW-019): note reminders assigned to / created by this user.
+  noteRemindersAssigned ProfileNoteReminder[] @relation("NoteReminderAssignee")
+  noteRemindersCreated  ProfileNoteReminder[] @relation("NoteReminderCreatedBy")
 }
 model Tenant {
   …
+  /// Phase 6 (TW-019): note reminders attributed to this tenant.
+  noteReminders ProfileNoteReminder[]
 }
 model ProfileNote {
   …
+  /// Phase 6 (TW-019): reminders of this note.
+  reminders   ProfileNoteReminder[]
 }
+/// Phase 6 Package C (TW-019, BD-34; migration saas_twp6_3_note_reminders):
+/// one reminder of one unified profile note for one responsible assignee at
+/// one scheduled instant (Europe/Bratislava entry). Never deleted. `version`
+/// changes on every reschedule / reassignment; the delivery identity is
+/// (reminder, version) on notification_subject_ledger.
+model ProfileNoteReminder {
+  id                String    @id @default(uuid())
+  noteId            String
+  tenantId          String
+  assigneeId        String
+  remindAt          DateTime
+  localDate         String
+  localTime         String
+  timeZone          String    @default("Europe/Bratislava")
+  /// SCHEDULED | COMPLETED | CANCELLED (CHECK constraint in the migration).
+  status            String    @default("SCHEDULED")
+  version           Int       @default(1)
+  dispatchedVersion Int?
+  deliveredAt       DateTime?
+  suppressedAt      DateTime?
+  suppressedReason  String?
+  createdById       String
+  createdAt         DateTime  @default(now())
+  updatedById       String?
+  updatedAt         DateTime  @default(now()) @updatedAt
+  completedById     String?
+  completedAt       DateTime?
+  cancelledById     String?
+  cancelledAt       DateTime?
+  cancelReason      String?
+
+  note      ProfileNote                @relation(fields: [noteId], references: [id], onDelete: Restrict)
+  tenant    Tenant                     @relation(fields: [tenantId], references: [id], onDelete: Restrict)
+  assignee  User                       @relation("NoteReminderAssignee", fields: [assigneeId], references: [id], onDelete: Restrict)
+  createdBy User                       @relation("NoteReminderCreatedBy", fields: [createdById], references: [id], onDelete: Restrict)
+  events    ProfileNoteReminderEvent[]
+
+  @@index([status, remindAt])
+  @@index([noteId])
+  @@index([assigneeId, status])
+  @@index([tenantId])
+  @@map("profile_note_reminders")
+}
+/// Phase 6 (TW-019): append-only reminder history (no note text).
+model ProfileNoteReminderEvent {
+  id         String   @id @default(uuid())
+  reminderId String
+  /// CREATED | RESCHEDULED | REASSIGNED | COMPLETED | CANCELLED | DISPATCHED | SUPPRESSED
+  action     String
+  actorId    String?
+  version    Int
+  details    Json?
+  createdAt  DateTime @default(now())
+
+  reminder ProfileNoteReminder @relation(fields: [reminderId], references: [id], onDelete: Restrict)
+
+  @@index([reminderId, createdAt])
+  @@map("profile_note_reminder_events")
+}
```

### 4.5 `migration.sql` (verbatim)

```sql
-- Phase 6 Package C — TW-019 note reminders (P6-SCHEMA: "note reminders",
-- "idempotency for the new features"; BD-34).
--
-- profile_note_reminders (new) — one reminder of ONE unified profile note
-- (profile_notes) for ONE responsible assignee at ONE scheduled instant:
--   * noteId        the parent note (RESTRICT: notes are only ever
--                   soft-deleted; a reminder never outlives its note row);
--   * tenantId      the authoritative tenant (the note owner's tenant when
--                   the reminder was created; RESTRICT);
--   * assigneeId    the responsible user (RESTRICT);
--   * remindAt      the unambiguous scheduled instant (UTC);
--     localDate / localTime / timeZone  what the user entered
--                   (Europe/Bratislava), for display and audit;
--   * status        SCHEDULED | COMPLETED | CANCELLED (no recurrence, no
--                   reopening, no escalation);
--   * version       incremented by every reschedule / reassignment: the
--                   delivery identity is (reminder, version), so a delivery
--                   queued for an older version is never sent;
--   * dispatchedVersion / deliveredAt / suppressedAt / suppressedReason
--                   the delivery state of the current version: dispatched
--                   once to the notification engine, or suppressed with the
--                   reason (assignee lost access, note deleted, …);
--   * created / updated / completed / cancelled attribution.
-- Rows are never deleted.
--
-- profile_note_reminder_events (new) — append-only history of a reminder
-- (created, rescheduled, reassigned, completed, cancelled, dispatched,
-- suppressed) with the actor, the version and safe details (no note text).
--
-- Duplicate prevention of deliveries uses the existing
-- notification_subject_ledger (subject NOTE_REMINDER, lifecycle "v<version>").
--
-- Additive only; idempotent; one transaction; verifies its objects. Never
-- run at start-up. No data is written.
BEGIN;

CREATE TABLE IF NOT EXISTS "profile_note_reminders" (
    "id" TEXT NOT NULL,
    "noteId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "assigneeId" TEXT NOT NULL,
    "remindAt" TIMESTAMP(3) NOT NULL,
    "localDate" TEXT NOT NULL,
    "localTime" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL DEFAULT 'Europe/Bratislava',
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "dispatchedVersion" INTEGER,
    "deliveredAt" TIMESTAMP(3),
    "suppressedAt" TIMESTAMP(3),
    "suppressedReason" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedById" TEXT,
    "completedAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,

    CONSTRAINT "profile_note_reminders_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "profile_note_reminders_status_remindAt_idx" ON "profile_note_reminders"("status", "remindAt");
CREATE INDEX IF NOT EXISTS "profile_note_reminders_noteId_idx" ON "profile_note_reminders"("noteId");
CREATE INDEX IF NOT EXISTS "profile_note_reminders_assigneeId_status_idx" ON "profile_note_reminders"("assigneeId", "status");
CREATE INDEX IF NOT EXISTS "profile_note_reminders_tenantId_idx" ON "profile_note_reminders"("tenantId");

CREATE TABLE IF NOT EXISTS "profile_note_reminder_events" (
    "id" TEXT NOT NULL,
    "reminderId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT,
    "version" INTEGER NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profile_note_reminder_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "profile_note_reminder_events_reminderId_createdAt_idx" ON "profile_note_reminder_events"("reminderId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminders_chk') THEN
    ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_chk" CHECK (
      "status" IN ('SCHEDULED', 'COMPLETED', 'CANCELLED')
      AND "version" >= 1
      AND ("dispatchedVersion" IS NULL OR ("dispatchedVersion" >= 1 AND "dispatchedVersion" <= "version"))
      AND (("status" = 'COMPLETED') = ("completedAt" IS NOT NULL AND "completedById" IS NOT NULL))
      AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL))
      AND ("status" = 'CANCELLED' OR "cancelReason" IS NULL)
      AND ("cancelReason" IS NULL OR length("cancelReason") <= 500)
      AND (("suppressedAt" IS NULL) = ("suppressedReason" IS NULL))
      AND "localDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND "localTime" ~ '^[0-9]{2}:[0-9]{2}$'
      AND "timeZone" = 'Europe/Bratislava');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminder_events_chk') THEN
    ALTER TABLE "profile_note_reminder_events" ADD CONSTRAINT "profile_note_reminder_events_chk" CHECK (
      "action" IN ('CREATED', 'RESCHEDULED', 'REASSIGNED', 'COMPLETED', 'CANCELLED', 'DISPATCHED', 'SUPPRESSED')
      AND "version" >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminders_noteId_fkey') THEN
    ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_noteId_fkey"
      FOREIGN KEY ("noteId") REFERENCES "profile_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminders_tenantId_fkey') THEN
    ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminders_assigneeId_fkey') THEN
    ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_assigneeId_fkey"
      FOREIGN KEY ("assigneeId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminders_createdById_fkey') THEN
    ALTER TABLE "profile_note_reminders" ADD CONSTRAINT "profile_note_reminders_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_note_reminder_events_reminderId_fkey') THEN
    ALTER TABLE "profile_note_reminder_events" ADD CONSTRAINT "profile_note_reminder_events_reminderId_fkey"
      FOREIGN KEY ("reminderId") REFERENCES "profile_note_reminders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'f' AND confdeltype = 'r' AND conname IN (
    'profile_note_reminders_noteId_fkey', 'profile_note_reminders_tenantId_fkey', 'profile_note_reminders_assigneeId_fkey',
    'profile_note_reminders_createdById_fkey', 'profile_note_reminder_events_reminderId_fkey');
  IF n <> 5 THEN RAISE EXCEPTION 'P6-3: expected 5 ON DELETE RESTRICT foreign keys, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'c' AND conname IN ('profile_note_reminders_chk', 'profile_note_reminder_events_chk');
  IF n <> 2 THEN RAISE EXCEPTION 'P6-3: expected 2 check constraints, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN (
    'profile_note_reminders_status_remindAt_idx', 'profile_note_reminders_noteId_idx', 'profile_note_reminders_assigneeId_status_idx',
    'profile_note_reminders_tenantId_idx', 'profile_note_reminder_events_reminderId_createdAt_idx');
  IF n <> 5 THEN RAISE EXCEPTION 'P6-3: expected 5 indexes, found %', n; END IF;
END $$;

COMMIT;
```

### 4.6 `migration.down.sql` (verbatim)

```sql
-- Phase 6 — GUARDED recovery script for saas_twp6_3_note_reminders.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_twp6_3_note_reminders';
-- and no reminder (or reminder history) exists: reminder identities and
-- their audit history must never be removed by a recovery. Roll forward
-- instead. Notes are never touched. Run without psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_twp6_3_note_reminders' THEN
    RAISE EXCEPTION 'P6_3_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF (to_regclass('profile_note_reminders') IS NOT NULL AND EXISTS (SELECT 1 FROM "profile_note_reminders"))
     OR (to_regclass('profile_note_reminder_events') IS NOT NULL AND EXISTS (SELECT 1 FROM "profile_note_reminder_events")) THEN
    RAISE EXCEPTION 'P6_3_RECOVERY_REFUSED: note reminders present; roll forward instead';
  END IF;
END $$;
DROP TABLE IF EXISTS "profile_note_reminder_events";
DROP TABLE IF EXISTS "profile_note_reminders";
COMMIT;
```

### 4.7 Existing-data compatibility

- The two tables are new and start empty. Notes, tenants and users are only referenced: they are in the manifest's `touches` list, and their pre-existing rows must stay unchanged.
- The foreign keys add a restriction to existing data. A note, tenant or user that has a reminder can no longer be hard-deleted. Notes are soft-deleted by design (BD-32).

### 4.8 Validation evidence

| Kind | Self-test check (verbatim) |
|---|---|
| Constraints | `C9 reminder: a scheduled reminder accepted` · `C9 reminder: unknown status, version 0, dispatched beyond the version refused (23514)` · `C9 reminder: COMPLETED / CANCELLED without attribution refused (23514)` · `C9 reminder: a cancel reason on a non-cancelled reminder, a suppression without a reason refused (23514)` · `C9 reminder: malformed local date / time and another time zone refused (23514)` · `C9 reminder: unknown note / assignee / tenant refused (FK 23503)` · `C9 reminder: the parent note and the assignee cannot be hard-deleted (23503, RESTRICT)` · `C9 reminder history: an event accepted; unknown action / version 0 refused (23514); unknown reminder refused (23503)` · `C9 reminder: a reminder with history cannot be hard-deleted (23503, RESTRICT)` |
| Conflicts | `X20 saas_twp6_3_note_reminders: preflight blocks …` (a three-column `profile_note_reminders`). `X21 …` (full table shape, but `noteId_fkey` `ON DELETE CASCADE`). Both are blocked by the preflight. With the preflight bypassed, both end in `APPLY_FAILED` and roll back (for X21, the migration's RESTRICT count raises) |
| Recovery | `R2 saas_twp6_3_note_reminders: recovery with its data present is refused by the script and changes nothing` (`P6_3_RECOVERY_REFUSED: note reminders present; roll forward instead`) · `R3 saas_twp6_3_note_reminders: recovered with neutral data (objects gone, history rolled back)` |

---

## 5. `saas_twp6_4_appointments` (P6-SCHEMA, TW-020, BD-35)

### 5.1 Approved scope

P6-SCHEMA: "appointments and their reminders" and "idempotency for the new features". BD-35: appointments for candidates and employees with type, date, time, place, notes, responsible user and status; a list and reminders; no external calendar; `Visa.appointmentDate` preserved (`66` §2).

### 5.2 Objects and justification

| Object | Definition | Justification |
|---|---|---|
| Table `appointments` (35 columns) | `tenantId`, `ownerType`, `applicantId`, `employeeId`, `type`, `typeDetail`, `startsAt` (UTC), `localDate`, `localTime`, `timeZone`, `location`, `notes`, `responsibleUserId`, `status`, `version`, reminder fields (`reminderAt`, `reminderLocalDate`, `reminderLocalTime`, `reminderVersion`, `reminderDispatchedVersion`, `reminderDeliveredAt`, `reminderSuppressedAt`, `reminderSuppressedReason`), `idempotencyKey`, attribution, `cancelReason`, `convertedAt` | One appointment of one existing person (no separate person identity). `version` is used for optimistic concurrency. One optional, explicitly entered reminder with its own delivery version. Rows are never deleted: cancellation is a state |
| Table `appointment_events` (7 columns) | `appointmentId`, `action`, `actorId`, `version`, `details` JSONB, `createdAt` | Append-only appointment history |
| Index `appointments_tenantId_startsAt_idx` | (`tenantId`, `startsAt`) | The tenant's list by date |
| Indexes `appointments_applicantId_idx`, `appointments_employeeId_idx` | (`applicantId`), (`employeeId`) | Appointments of one person (profile tab, conversion) |
| Index `appointments_responsibleUserId_status_idx` | (`responsibleUserId`, `status`) | Filter by responsible user |
| Index `appointments_status_reminderAt_idx` | (`status`, `reminderAt`) | The reminder due scan |
| Partial UNIQUE index `appointments_idempotency_key` | (`tenantId`, `createdById`, `idempotencyKey`) `WHERE "idempotencyKey" IS NOT NULL` | A retried or concurrent duplicate submission by one user in one tenant creates one appointment |
| Index `appointment_events_appointmentId_createdAt_idx` | (`appointmentId`, `createdAt`) | The history of one appointment in order |
| CHECK `appointments_chk` | Owner consistency (`APPLICANT`: applicant set, no employee, not converted; `EMPLOYEE`: employee set, and a conversion keeps the applicant); `type` matches `^[A-Z][A-Z_]{1,39}$`; length limits (detail 120, location 200, notes 2000, cancel reason 500); three states; `version >= 1`; completion and cancellation attribution; local date, time and zone formats; the reminder's instant and local values set together, in format, not after `startsAt`; `reminderVersion >= 1`; dispatched within the version; suppression with a reason; `idempotencyKey` 8–100 characters | The type catalogue is a pending business decision, so the database bounds only the code's shape (`66` §3). The remaining rules mirror the note-reminder rules |
| CHECK `appointment_events_chk` | `action` in the nine known actions; `version >= 1` | Only known history actions |
| FKs (all `ON DELETE RESTRICT ON UPDATE CASCADE`) | `tenantId` → `tenants`; `applicantId` → `applicants`; `employeeId` → `employees`; `responsibleUserId` → `users`; `createdById` → `users`; events `appointmentId` → `appointments` | Appointment identities, their people and their history cannot be removed by a hard delete |

### 5.3 Index and constraint definitions as stored

```text
-- table appointments: 35 columns
appointments_applicantId_idx: CREATE INDEX "appointments_applicantId_idx" ON appointments USING btree ("applicantId")
appointments_employeeId_idx: CREATE INDEX "appointments_employeeId_idx" ON appointments USING btree ("employeeId")
appointments_idempotency_key: CREATE UNIQUE INDEX appointments_idempotency_key ON appointments USING btree ("tenantId", "createdById", "idempotencyKey") WHERE ("idempotencyKey" IS NOT NULL)
appointments_pkey: CREATE UNIQUE INDEX appointments_pkey ON appointments USING btree (id)
appointments_responsibleUserId_status_idx: CREATE INDEX "appointments_responsibleUserId_status_idx" ON appointments USING btree ("responsibleUserId", status)
appointments_status_reminderAt_idx: CREATE INDEX "appointments_status_reminderAt_idx" ON appointments USING btree (status, "reminderAt")
appointments_tenantId_startsAt_idx: CREATE INDEX "appointments_tenantId_startsAt_idx" ON appointments USING btree ("tenantId", "startsAt")
appointments_applicantId_fkey: FOREIGN KEY ("applicantId") REFERENCES applicants(id) ON UPDATE CASCADE ON DELETE RESTRICT
appointments_chk: CHECK ((((("ownerType" = 'APPLICANT'::text) AND ("applicantId" IS NOT NULL) AND ("employeeId" IS NULL) AND ("convertedAt" IS NULL)) OR (("ownerType" = 'EMPLOYEE'::text) AND ("employeeId" IS NOT NULL) AND (("convertedAt" IS NULL) OR ("applicantId" IS NOT NULL)))) AND (type ~ '^[A-Z][A-Z_]{1,39}$'::text) AND (("typeDetail" IS NULL) OR (length("typeDetail") <= 120)) AND ((location IS NULL) OR (length(location) <= 200)) AND ((notes IS NULL) OR (length(notes) <= 2000)) AND (status = ANY (ARRAY['SCHEDULED'::text, 'COMPLETED'::text, 'CANCELLED'::text])) AND (version >= 1) AND ((status = 'COMPLETED'::text) = (("completedAt" IS NOT NULL) AND ("completedById" IS NOT NULL))) AND ((status = 'CANCELLED'::text) = (("cancelledAt" IS NOT NULL) AND ("cancelledById" IS NOT NULL))) AND ((status = 'CANCELLED'::text) OR ("cancelReason" IS NULL)) AND (("cancelReason" IS NULL) OR (length("cancelReason") <= 500)) AND ("localDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'::text) AND ("localTime" ~ '^[0-9]{2}:[0-9]{2}$'::text) AND ("timeZone" = 'Europe/Bratislava'::text) AND ((("reminderAt" IS NULL) = ("reminderLocalDate" IS NULL)) AND (("reminderAt" IS NULL) = ("reminderLocalTime" IS NULL))) AND (("reminderLocalDate" IS NULL) OR ("reminderLocalDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'::text)) AND (("reminderLocalTime" IS NULL) OR ("reminderLocalTime" ~ '^[0-9]{2}:[0-9]{2}$'::text)) AND (("reminderAt" IS NULL) OR ("reminderAt" <= "startsAt")) AND ("reminderVersion" >= 1) AND (("reminderDispatchedVersion" IS NULL) OR (("reminderDispatchedVersion" >= 1) AND ("reminderDispatchedVersion" <= "reminderVersion"))) AND (("reminderSuppressedAt" IS NULL) = ("reminderSuppressedReason" IS NULL)) AND (("idempotencyKey" IS NULL) OR ((length("idempotencyKey") >= 8) AND (length("idempotencyKey") <= 100)))))
appointments_createdById_fkey: FOREIGN KEY ("createdById") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT
appointments_employeeId_fkey: FOREIGN KEY ("employeeId") REFERENCES employees(id) ON UPDATE CASCADE ON DELETE RESTRICT
appointments_pkey: PRIMARY KEY (id)
appointments_responsibleUserId_fkey: FOREIGN KEY ("responsibleUserId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT
appointments_tenantId_fkey: FOREIGN KEY ("tenantId") REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT
-- table appointment_events: 7 columns
appointment_events_appointmentId_createdAt_idx: CREATE INDEX "appointment_events_appointmentId_createdAt_idx" ON appointment_events USING btree ("appointmentId", "createdAt")
appointment_events_pkey: CREATE UNIQUE INDEX appointment_events_pkey ON appointment_events USING btree (id)
appointment_events_appointmentId_fkey: FOREIGN KEY ("appointmentId") REFERENCES appointments(id) ON UPDATE CASCADE ON DELETE RESTRICT
appointment_events_chk: CHECK (((action = ANY (ARRAY['CREATED'::text, 'UPDATED'::text, 'RESCHEDULED'::text, 'REASSIGNED'::text, 'COMPLETED'::text, 'CANCELLED'::text, 'CONVERTED'::text, 'REMINDER_DISPATCHED'::text, 'REMINDER_SUPPRESSED'::text])) AND (version >= 1)))
appointment_events_pkey: PRIMARY KEY (id)
```

### 5.4 Prisma schema diff

```diff
 model User {
   …
+  /// Phase 6 (TW-020): appointments this user is responsible for / created.
+  appointmentsResponsible Appointment[] @relation("AppointmentResponsible")
+  appointmentsCreated     Appointment[] @relation("AppointmentCreatedBy")
 }
 model Employee {
   …
+  /// Phase 6 (TW-020): appointments of this employee.
+  appointments Appointment[]
 }
 model Applicant {
   …
+  /// Phase 6 (TW-020): appointments of this applicant / candidate (kept as provenance after a conversion).
+  appointments Appointment[]
 }
 model Tenant {
   …
+  /// Phase 6 (TW-020): appointments attributed to this tenant.
+  appointments  Appointment[]
 }
+/// Phase 6 (TW-020 / BD-35): an appointment of one applicant / candidate or
+/// employee. Never deleted (cancellation is a state). One optional,
+/// explicitly entered reminder for the responsible user; its delivery
+/// version changes whenever the reminder time, the appointment time or the
+/// responsible user changes. CHECK constraints in the migration.
+model Appointment {
+  id                        String    @id @default(uuid())
+  tenantId                  String
+  /// APPLICANT | EMPLOYEE
+  ownerType                 String
+  applicantId               String?
+  employeeId                String?
+  type                      String
+  typeDetail                String?
+  startsAt                  DateTime
+  localDate                 String
+  localTime                 String
+  timeZone                  String    @default("Europe/Bratislava")
+  location                  String?
+  notes                     String?
+  responsibleUserId         String
+  /// SCHEDULED | COMPLETED | CANCELLED
+  status                    String    @default("SCHEDULED")
+  version                   Int       @default(1)
+  reminderAt                DateTime?
+  reminderLocalDate         String?
+  reminderLocalTime         String?
+  reminderVersion           Int       @default(1)
+  reminderDispatchedVersion Int?
+  reminderDeliveredAt       DateTime?
+  reminderSuppressedAt      DateTime?
+  reminderSuppressedReason  String?
+  idempotencyKey            String?
+  createdById               String
+  createdAt                 DateTime  @default(now())
+  updatedById               String?
+  updatedAt                 DateTime  @default(now()) @updatedAt
+  completedById             String?
+  completedAt               DateTime?
+  cancelledById             String?
+  cancelledAt               DateTime?
+  cancelReason              String?
+  convertedAt               DateTime?
+
+  tenant      Tenant             @relation(fields: [tenantId], references: [id], onDelete: Restrict)
+  applicant   Applicant?         @relation(fields: [applicantId], references: [id], onDelete: Restrict)
+  employee    Employee?          @relation(fields: [employeeId], references: [id], onDelete: Restrict)
+  responsible User               @relation("AppointmentResponsible", fields: [responsibleUserId], references: [id], onDelete: Restrict)
+  createdBy   User               @relation("AppointmentCreatedBy", fields: [createdById], references: [id], onDelete: Restrict)
+  events      AppointmentEvent[]
+
+  @@index([tenantId, startsAt])
+  @@index([applicantId])
+  @@index([employeeId])
+  @@index([responsibleUserId, status])
+  @@index([status, reminderAt])
+  @@map("appointments")
+}
+/// Phase 6 (TW-020): append-only appointment history.
+model AppointmentEvent {
+  id            String   @id @default(uuid())
+  appointmentId String
+  /// CREATED | UPDATED | RESCHEDULED | REASSIGNED | COMPLETED | CANCELLED | CONVERTED | REMINDER_DISPATCHED | REMINDER_SUPPRESSED
+  action        String
+  actorId       String?
+  version       Int
+  details       Json?
+  createdAt     DateTime @default(now())
+
+  appointment Appointment @relation(fields: [appointmentId], references: [id], onDelete: Restrict)
+
+  @@index([appointmentId, createdAt])
+  @@map("appointment_events")
+}
```

The partial unique index `appointments_idempotency_key` is not in the Prisma schema (§1.8).

### 5.5 `migration.sql` (verbatim)

```sql
-- Phase 6 Package D — TW-020 appointments (P6-SCHEMA: "appointments and
-- their reminders", "idempotency for the new features"; BD-35).
--
-- No appointment structure exists (only visas.appointmentDate, which is kept
-- untouched and is never synchronized). One new table for the appointment,
-- one append-only history table:
--
-- appointments — one appointment of ONE person (applicant / candidate or
-- employee; no separate person identity):
--   * ownerType      APPLICANT | EMPLOYEE (a candidate is an applicant tier);
--     applicantId    the applicant / candidate (RESTRICT); kept after a
--                    conversion as the original lifecycle provenance;
--     employeeId     the employee (RESTRICT), set at creation for an
--                    employee or by the atomic candidate → employee
--                    conversion (convertedAt);
--   * tenantId       the authoritative tenant (the person's tenant; RESTRICT);
--   * type / typeDetail   the appointment type (a code from the application's
--                    list; the catalog is a pending business decision, so the
--                    database only bounds its shape) and an optional detail;
--   * startsAt       the unambiguous instant (UTC); localDate / localTime /
--                    timeZone what the user entered (Europe/Bratislava);
--   * location, notes, responsibleUserId (RESTRICT);
--   * status         SCHEDULED | COMPLETED | CANCELLED (no recurrence, no
--                    reopening);
--   * version        optimistic concurrency, +1 on every change;
--   * reminder*      ONE optional, explicitly entered reminder (no automatic
--                    offset): its instant and entered local values, its
--                    delivery version (raised whenever the reminder time, the
--                    appointment time or the responsible user changes, so a
--                    delivery queued for an older schedule is never sent) and
--                    the delivery state of that version;
--   * idempotencyKey the client's submission key: a retried or concurrent
--                    duplicate submission of one user in one tenant creates
--                    ONE appointment (partial unique index);
--   * created / updated / completed / cancelled attribution.
-- Rows are never deleted (cancellation is a state).
--
-- appointment_events — append-only history (created, updated, rescheduled,
-- reassigned, completed, cancelled, converted, reminder dispatched /
-- suppressed) with actor, version and safe details.
--
-- Additive only; idempotent; one transaction; verifies its objects. Never
-- run at start-up. No data is written.
BEGIN;

CREATE TABLE IF NOT EXISTS "appointments" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ownerType" TEXT NOT NULL,
    "applicantId" TEXT,
    "employeeId" TEXT,
    "type" TEXT NOT NULL,
    "typeDetail" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "localDate" TEXT NOT NULL,
    "localTime" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL DEFAULT 'Europe/Bratislava',
    "location" TEXT,
    "notes" TEXT,
    "responsibleUserId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "reminderAt" TIMESTAMP(3),
    "reminderLocalDate" TEXT,
    "reminderLocalTime" TEXT,
    "reminderVersion" INTEGER NOT NULL DEFAULT 1,
    "reminderDispatchedVersion" INTEGER,
    "reminderDeliveredAt" TIMESTAMP(3),
    "reminderSuppressedAt" TIMESTAMP(3),
    "reminderSuppressedReason" TEXT,
    "idempotencyKey" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedById" TEXT,
    "completedAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "convertedAt" TIMESTAMP(3),

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "appointments_tenantId_startsAt_idx" ON "appointments"("tenantId", "startsAt");
CREATE INDEX IF NOT EXISTS "appointments_applicantId_idx" ON "appointments"("applicantId");
CREATE INDEX IF NOT EXISTS "appointments_employeeId_idx" ON "appointments"("employeeId");
CREATE INDEX IF NOT EXISTS "appointments_responsibleUserId_status_idx" ON "appointments"("responsibleUserId", "status");
CREATE INDEX IF NOT EXISTS "appointments_status_reminderAt_idx" ON "appointments"("status", "reminderAt");
CREATE UNIQUE INDEX IF NOT EXISTS "appointments_idempotency_key" ON "appointments"("tenantId", "createdById", "idempotencyKey") WHERE "idempotencyKey" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "appointment_events" (
    "id" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT,
    "version" INTEGER NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "appointment_events_appointmentId_createdAt_idx" ON "appointment_events"("appointmentId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_chk') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_chk" CHECK (
      (("ownerType" = 'APPLICANT' AND "applicantId" IS NOT NULL AND "employeeId" IS NULL AND "convertedAt" IS NULL)
        OR ("ownerType" = 'EMPLOYEE' AND "employeeId" IS NOT NULL AND ("convertedAt" IS NULL OR "applicantId" IS NOT NULL)))
      AND "type" ~ '^[A-Z][A-Z_]{1,39}$'
      AND ("typeDetail" IS NULL OR length("typeDetail") <= 120)
      AND ("location" IS NULL OR length("location") <= 200)
      AND ("notes" IS NULL OR length("notes") <= 2000)
      AND "status" IN ('SCHEDULED', 'COMPLETED', 'CANCELLED')
      AND "version" >= 1
      AND (("status" = 'COMPLETED') = ("completedAt" IS NOT NULL AND "completedById" IS NOT NULL))
      AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL))
      AND ("status" = 'CANCELLED' OR "cancelReason" IS NULL)
      AND ("cancelReason" IS NULL OR length("cancelReason") <= 500)
      AND "localDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND "localTime" ~ '^[0-9]{2}:[0-9]{2}$'
      AND "timeZone" = 'Europe/Bratislava'
      AND (("reminderAt" IS NULL) = ("reminderLocalDate" IS NULL) AND ("reminderAt" IS NULL) = ("reminderLocalTime" IS NULL))
      AND ("reminderLocalDate" IS NULL OR "reminderLocalDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
      AND ("reminderLocalTime" IS NULL OR "reminderLocalTime" ~ '^[0-9]{2}:[0-9]{2}$')
      AND ("reminderAt" IS NULL OR "reminderAt" <= "startsAt")
      AND "reminderVersion" >= 1
      AND ("reminderDispatchedVersion" IS NULL OR ("reminderDispatchedVersion" >= 1 AND "reminderDispatchedVersion" <= "reminderVersion"))
      AND (("reminderSuppressedAt" IS NULL) = ("reminderSuppressedReason" IS NULL))
      AND ("idempotencyKey" IS NULL OR length("idempotencyKey") BETWEEN 8 AND 100));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointment_events_chk') THEN
    ALTER TABLE "appointment_events" ADD CONSTRAINT "appointment_events_chk" CHECK (
      "action" IN ('CREATED', 'UPDATED', 'RESCHEDULED', 'REASSIGNED', 'COMPLETED', 'CANCELLED', 'CONVERTED', 'REMINDER_DISPATCHED', 'REMINDER_SUPPRESSED')
      AND "version" >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_tenantId_fkey') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_applicantId_fkey') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_applicantId_fkey"
      FOREIGN KEY ("applicantId") REFERENCES "applicants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_employeeId_fkey') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_employeeId_fkey"
      FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_responsibleUserId_fkey') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_responsibleUserId_fkey"
      FOREIGN KEY ("responsibleUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointments_createdById_fkey') THEN
    ALTER TABLE "appointments" ADD CONSTRAINT "appointments_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'appointment_events_appointmentId_fkey') THEN
    ALTER TABLE "appointment_events" ADD CONSTRAINT "appointment_events_appointmentId_fkey"
      FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'f' AND confdeltype = 'r' AND conname IN (
    'appointments_tenantId_fkey', 'appointments_applicantId_fkey', 'appointments_employeeId_fkey',
    'appointments_responsibleUserId_fkey', 'appointments_createdById_fkey', 'appointment_events_appointmentId_fkey');
  IF n <> 6 THEN RAISE EXCEPTION 'P6-4: expected 6 ON DELETE RESTRICT foreign keys, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'c' AND conname IN ('appointments_chk', 'appointment_events_chk');
  IF n <> 2 THEN RAISE EXCEPTION 'P6-4: expected 2 check constraints, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN (
    'appointments_tenantId_startsAt_idx', 'appointments_applicantId_idx', 'appointments_employeeId_idx',
    'appointments_responsibleUserId_status_idx', 'appointments_status_reminderAt_idx', 'appointments_idempotency_key',
    'appointment_events_appointmentId_createdAt_idx');
  IF n <> 7 THEN RAISE EXCEPTION 'P6-4: expected 7 indexes, found %', n; END IF;
END $$;

COMMIT;
```

### 5.6 `migration.down.sql` (verbatim)

```sql
-- Phase 6 — GUARDED recovery script for saas_twp6_4_appointments.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_twp6_4_appointments';
-- and no appointment (or appointment history) exists: appointment identities,
-- their reminder history and audit history must never be removed by a
-- recovery. Roll forward instead. Visas, applicants and employees are never
-- touched. Run without psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_twp6_4_appointments' THEN
    RAISE EXCEPTION 'P6_4_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF (to_regclass('appointments') IS NOT NULL AND EXISTS (SELECT 1 FROM "appointments"))
     OR (to_regclass('appointment_events') IS NOT NULL AND EXISTS (SELECT 1 FROM "appointment_events")) THEN
    RAISE EXCEPTION 'P6_4_RECOVERY_REFUSED: appointments present; roll forward instead';
  END IF;
END $$;
DROP TABLE IF EXISTS "appointment_events";
DROP TABLE IF EXISTS "appointments";
COMMIT;
```

### 5.7 Existing-data compatibility

- Both tables are new and start empty. Tenants, applicants, employees and users are only referenced (manifest `touches`), and their pre-existing rows must stay unchanged.
- `visas.appointmentDate` is not touched by the migration. It is never synchronized by the application: `P6-APT-VISA-01` asserts that `appointmentDate`, `updatedAt`, `status` and `embassy` stay identical (`63`).
- The foreign keys add a restriction to existing data: a person or user with an appointment can no longer be hard-deleted.

### 5.8 Validation evidence

| Kind | Self-test check (verbatim) |
|---|---|
| Constraints | `C10 appointment: applicant and employee appointments accepted` · `C10 appointment: owner type / owner columns mismatch refused (23514)` · `C10 appointment: malformed type, over-long detail / location / notes refused (23514)` · `C10 appointment: unknown status, version 0, COMPLETED / CANCELLED without attribution, a reason when not cancelled refused (23514)` · `C10 appointment: malformed local values and another time zone refused (23514)` · `C10 appointment: a reminder needs both local values, may not follow the start, and is dispatched within its version (23514)` · `C10 appointment: one idempotency key per (tenant, creator) (23505); short keys refused (23514)` · `C10 appointment: unknown tenant / applicant / employee / responsible user refused (FK 23503)` · `C10 appointment: the applicant, the employee and the responsible user cannot be hard-deleted (23503, RESTRICT)` · `C10 appointment history: an event accepted; unknown action / version 0 refused (23514); unknown appointment refused (23503)` · `C10 appointment: an appointment with history cannot be hard-deleted (23503, RESTRICT)` |
| Conflicts | `X22 saas_twp6_4_appointments: preflight blocks …` (a three-column `appointments`; `APPLY_FAILED` when bypassed). `X23 saas_twp6_4_appointments: preflight blocks (OBJECT_EXISTS_WITH_OTHER_DEFINITION) and nothing changes` and `X23 saas_twp6_4_appointments: with the preflight bypassed (self-test hook) the run is still refused (VERIFY_FAILED) and rolled back — catalog, rows and history unchanged`. X23 = an `appointment_events` table of the right shape with a foreign CHECK `appointment_events_chk` (`action <> ''`). **The migration alone does not detect X23** (§7.3) |
| Recovery | `R2 saas_twp6_4_appointments: recovery with its data present is refused by the script and changes nothing` (`P6_4_RECOVERY_REFUSED: appointments present; roll forward instead`) · `R3 saas_twp6_4_appointments: recovered with neutral data (objects gone, history rolled back)` |

---

## 6. `saas_twp6_5_financial_batches` (P6-SCHEMA, TW-026, BD-39, BD-40, BD-42)

### 6.1 Approved scope

P6-SCHEMA: "bulk financial batch identity", "financial batch traceability" and "idempotency for the new features". The existing finance model is kept: every record of a batch is an ordinary `financial_records` row with the same columns, balance semantics and per-record audit (`64`).

### 6.2 Objects and justification

| Object | Definition | Justification |
|---|---|---|
| Table `financial_batches` (13 columns) | `tenantId`, `actorId`, `idempotencyKey`, `requestHash`, `transactionType`, `transactionDate`, `currency`, `amountPerEmployee` DECIMAL(10,2), `employeeCount`, `totalAmount` DECIMAL(14,2), `description`, `createdAt` | **Batch identity.** It is written in the same transaction as its records and audit rows, so a row exists only for a committed batch. It is also the durable idempotency state. It is never updated or deleted |
| UNIQUE index `financial_batches_idempotency_key` | (`actorId`, `idempotencyKey`) | **Idempotency.** A retried or concurrent identical submission resolves to the one committed batch. `requestHash` (SHA-256 of the canonical request) lets the server refuse a reused key that comes with a different request. A rolled-back batch leaves no row, so its key stays usable |
| Index `financial_batches_tenantId_createdAt_idx` | (`tenantId`, `createdAt`) | Batches of a tenant in time order |
| CHECK `financial_batches_chk` | Key length 8–100; `requestHash` is 64 lowercase hex characters; type length 1–200; currency `^[A-Z]{3}$`; amount > 0; count >= 1; `totalAmount = amountPerEmployee * employeeCount` exactly; description at most 500 characters | Material financial facts are well-formed. The stored total is exactly derivable |
| FKs `financial_batches_tenantId_fkey`, `financial_batches_actorId_fkey` | → `tenants`, → `users`, `ON DELETE RESTRICT ON UPDATE CASCADE` | Authoritative tenant and committing user cannot be hard-deleted under a batch |
| Column `financial_records."batchId"` | TEXT NULL, no default | **Traceability.** NULL for an individually created record; the batch for a bulk-created record. Never changed |
| Index `financial_records_batchId_idx` | (`batchId`) | Records of one batch |
| FK `financial_records_batchId_fkey` | → `financial_batches(id)` `ON DELETE RESTRICT ON UPDATE CASCADE` | A batch with records cannot be deleted |

### 6.3 Index and constraint definitions as stored

```text
-- table financial_batches: 13 columns
financial_batches_idempotency_key: CREATE UNIQUE INDEX financial_batches_idempotency_key ON financial_batches USING btree ("actorId", "idempotencyKey")
financial_batches_pkey: CREATE UNIQUE INDEX financial_batches_pkey ON financial_batches USING btree (id)
financial_batches_tenantId_createdAt_idx: CREATE INDEX "financial_batches_tenantId_createdAt_idx" ON financial_batches USING btree ("tenantId", "createdAt")
financial_batches_actorId_fkey: FOREIGN KEY ("actorId") REFERENCES users(id) ON UPDATE CASCADE ON DELETE RESTRICT
financial_batches_chk: CHECK ((((length("idempotencyKey") >= 8) AND (length("idempotencyKey") <= 100)) AND ("requestHash" ~ '^[0-9a-f]{64}$'::text) AND ((length("transactionType") >= 1) AND (length("transactionType") <= 200)) AND (currency ~ '^[A-Z]{3}$'::text) AND ("amountPerEmployee" > (0)::numeric) AND ("employeeCount" >= 1) AND ("totalAmount" = ("amountPerEmployee" * ("employeeCount")::numeric)) AND ((description IS NULL) OR (length(description) <= 500))))
financial_batches_pkey: PRIMARY KEY (id)
financial_batches_tenantId_fkey: FOREIGN KEY ("tenantId") REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT
-- on existing tables
column financial_records.batchId: text, nullable YES, default none
financial_records_batchId_idx: CREATE INDEX "financial_records_batchId_idx" ON financial_records USING btree ("batchId")
financial_records_batchId_fkey: FOREIGN KEY ("batchId") REFERENCES financial_batches(id) ON UPDATE CASCADE ON DELETE RESTRICT
```

### 6.4 Prisma schema diff

```diff
 model User {
   …
+  /// Phase 6 (TW-026): bulk financial batches this user committed.
+  financialBatches        FinancialBatch[] @relation("FinancialBatchActor")
 }
 model Tenant {
   …
+  /// Phase 6 (TW-026): bulk financial batches committed in this tenant.
+  financialBatches FinancialBatch[]
 }
 model FinancialRecord {
   …
   tenantId    String?
+  /// Phase 6 (TW-026): the bulk batch that created this record (NULL for an
+  /// individually created record). Never changed after creation.
+  batchId     String?
+  batch       FinancialBatch?             @relation(fields: [batchId], references: [id], onDelete: Restrict)
   …
   @@index([tenantId, transactionDate])
+  @@index([batchId])
   @@map("financial_records")
 }
+/// Phase 6 (TW-026 / BD-39, BD-40, BD-42): one committed bulk financial
+/// transaction — the same existing transaction type, date, currency and
+/// amount applied to an explicit set of employees of ONE tenant, all in one
+/// database transaction. A row exists only for a committed batch (it is
+/// written in the same transaction as its records), so it is also the
+/// durable idempotency state: one batch per (actor, idempotency key), bound
+/// to the request hash. Never updated or deleted. CHECK constraints in the
+/// migration.
+model FinancialBatch {
+  id                String   @id @default(uuid())
+  tenantId          String
+  actorId           String
+  idempotencyKey    String
+  requestHash       String
+  transactionType   String
+  transactionDate   DateTime
+  currency          String
+  amountPerEmployee Decimal  @db.Decimal(10, 2)
+  employeeCount     Int
+  totalAmount       Decimal  @db.Decimal(14, 2)
+  description       String?
+  createdAt         DateTime @default(now())
+
+  tenant  Tenant            @relation(fields: [tenantId], references: [id], onDelete: Restrict)
+  actor   User              @relation("FinancialBatchActor", fields: [actorId], references: [id], onDelete: Restrict)
+  records FinancialRecord[]
+
+  @@unique([actorId, idempotencyKey], map: "financial_batches_idempotency_key")
+  @@index([tenantId, createdAt])
+  @@map("financial_batches")
+}
```

### 6.5 `migration.sql` (verbatim)

```sql
-- Phase 6 Package E — TW-026 bulk financial transactions (P6-SCHEMA: "bulk
-- financial batch identity", "financial batch traceability", "idempotency
-- for the new features"; BD-39, BD-40, BD-42).
--
-- The existing finance model is kept as it is: every record of a batch is an
-- ordinary financial_records row (same columns, same balance semantics, same
-- per-record audit). Two additive objects only:
--
-- financial_batches — one COMMITTED bulk transaction. It is written in the
-- same database transaction as its records and audit entries, so a row
-- exists only when the whole batch committed. It is also the durable
-- idempotency state: UNIQUE (actorId, idempotencyKey) makes a retried or
-- concurrent identical submission resolve to the one committed batch, and
-- requestHash (SHA-256 of the canonical request: actor, tenant, sorted
-- employee ids, type, date, amount, currency, description) lets the server
-- refuse a reused key with a different request. A batch that rolls back
-- leaves no row, so its key stays usable. Columns:
--   tenantId          the authoritative target tenant (RESTRICT);
--   actorId           the committing user (RESTRICT);
--   transactionType / transactionDate / currency / amountPerEmployee
--                     the material financial facts (existing semantics);
--   employeeCount / totalAmount   exact NUMERIC; total = amount × count;
--   description       the optional text applied to every record.
-- Never updated or deleted.
--
-- financial_records."batchId" — NULL for an individually created record;
-- the batch of a bulk-created record (RESTRICT). Never changed.
--
-- Additive only; idempotent; one transaction; verifies its objects. Never
-- run at start-up. No data is written; existing financial records keep
-- batchId NULL.
BEGIN;

CREATE TABLE IF NOT EXISTS "financial_batches" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "transactionType" TEXT NOT NULL,
    "transactionDate" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL,
    "amountPerEmployee" DECIMAL(10,2) NOT NULL,
    "employeeCount" INTEGER NOT NULL,
    "totalAmount" DECIMAL(14,2) NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "financial_batches_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "financial_batches_idempotency_key" ON "financial_batches"("actorId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "financial_batches_tenantId_createdAt_idx" ON "financial_batches"("tenantId", "createdAt");

ALTER TABLE "financial_records" ADD COLUMN IF NOT EXISTS "batchId" TEXT;
CREATE INDEX IF NOT EXISTS "financial_records_batchId_idx" ON "financial_records"("batchId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_batches_chk') THEN
    ALTER TABLE "financial_batches" ADD CONSTRAINT "financial_batches_chk" CHECK (
      length("idempotencyKey") BETWEEN 8 AND 100
      AND "requestHash" ~ '^[0-9a-f]{64}$'
      AND length("transactionType") BETWEEN 1 AND 200
      AND "currency" ~ '^[A-Z]{3}$'
      AND "amountPerEmployee" > 0
      AND "employeeCount" >= 1
      AND "totalAmount" = "amountPerEmployee" * "employeeCount"
      AND ("description" IS NULL OR length("description") <= 500));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_batches_tenantId_fkey') THEN
    ALTER TABLE "financial_batches" ADD CONSTRAINT "financial_batches_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_batches_actorId_fkey') THEN
    ALTER TABLE "financial_batches" ADD CONSTRAINT "financial_batches_actorId_fkey"
      FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_records_batchId_fkey') THEN
    ALTER TABLE "financial_records" ADD CONSTRAINT "financial_records_batchId_fkey"
      FOREIGN KEY ("batchId") REFERENCES "financial_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'f' AND confdeltype = 'r' AND conname IN (
    'financial_batches_tenantId_fkey', 'financial_batches_actorId_fkey', 'financial_records_batchId_fkey');
  IF n <> 3 THEN RAISE EXCEPTION 'P6-5: expected 3 ON DELETE RESTRICT foreign keys, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_constraint WHERE contype = 'c' AND conname = 'financial_batches_chk';
  IF n <> 1 THEN RAISE EXCEPTION 'P6-5: expected 1 check constraint, found %', n; END IF;
  SELECT count(*) INTO n FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN (
    'financial_batches_idempotency_key', 'financial_batches_tenantId_createdAt_idx', 'financial_records_batchId_idx');
  IF n <> 3 THEN RAISE EXCEPTION 'P6-5: expected 3 indexes, found %', n; END IF;
  SELECT count(*) INTO n FROM information_schema.columns
   WHERE table_schema = current_schema() AND table_name = 'financial_records' AND column_name = 'batchId' AND data_type = 'text' AND is_nullable = 'YES';
  IF n <> 1 THEN RAISE EXCEPTION 'P6-5: financial_records.batchId missing or not a nullable text column'; END IF;
END $$;

COMMIT;
```

### 6.6 `migration.down.sql` (verbatim)

```sql
-- Phase 6 — GUARDED recovery script for saas_twp6_5_financial_batches.
--
-- Refuses unless maintenance is confirmed for exactly this recovery:
--   SET tempworks.recovery_confirmed = 'saas_twp6_5_financial_batches';
-- and no financial batch exists and no financial record carries a batch:
-- committed batch identities and the traceability of bulk-created financial
-- records must never be removed by a recovery. Roll forward instead.
-- Financial records themselves are never deleted or changed. Run without
-- psql's -1 option.
BEGIN;
DO $$
BEGIN
  IF current_setting('tempworks.recovery_confirmed', true) IS DISTINCT FROM 'saas_twp6_5_financial_batches' THEN
    RAISE EXCEPTION 'P6_5_RECOVERY_REFUSED: maintenance not confirmed';
  END IF;
  IF (to_regclass('financial_batches') IS NOT NULL AND EXISTS (SELECT 1 FROM "financial_batches"))
     OR (EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'financial_records' AND column_name = 'batchId')
         AND EXISTS (SELECT 1 FROM "financial_records" WHERE "batchId" IS NOT NULL)) THEN
    RAISE EXCEPTION 'P6_5_RECOVERY_REFUSED: financial batches present; roll forward instead';
  END IF;
END $$;
ALTER TABLE "financial_records" DROP CONSTRAINT IF EXISTS "financial_records_batchId_fkey";
DROP INDEX IF EXISTS "financial_records_batchId_idx";
ALTER TABLE "financial_records" DROP COLUMN IF EXISTS "batchId";
DROP TABLE IF EXISTS "financial_batches";
COMMIT;
```

### 6.7 Existing-data compatibility

- `ADD COLUMN IF NOT EXISTS "batchId" TEXT` has no default. Every existing financial record gets `batchId` NULL, meaning "individually created". No other value of an existing record changes.
- `financial_records` is in the manifest's `touches` list. The executor hashes the pre-existing rows on their pre-existing columns before and after the body, inside the transaction, and refuses the apply on any difference.
- In the self-test, the seeded record (`Cash Advance`, 120.50 EUR) is checked explicitly: `C11 financial batch: the pre-existing financial record keeps batchId NULL and its values`.
- **Not measured: lock time on large tables.** On a large `financial_records` table the non-concurrent `CREATE INDEX` and the FK validation hold table locks for their duration (general PostgreSQL behaviour). This was not measured. Only synthetic data exists locally.

### 6.8 Validation evidence

| Kind | Self-test check (verbatim) |
|---|---|
| Constraints | `C11 financial batch: the pre-existing financial record keeps batchId NULL and its values` · `C11 financial batch: a consistent batch accepted` · `C11 financial batch: total must equal amount × count exactly (23514)` · `C11 financial batch: zero / negative amount, zero employees, malformed currency / hash, short key, over-long description refused (23514)` · `C11 financial batch: one batch per (actor, idempotency key) (23505)` · `C11 financial batch: unknown tenant / actor refused (FK 23503)` · `C11 financial record: batchId must reference an existing batch (23503); a batch with records cannot be hard-deleted (23503, RESTRICT)` |
| Conflicts | `X24 saas_twp6_5_financial_batches: preflight blocks …` (a three-column `financial_batches`; `APPLY_FAILED` when bypassed). `X25 …` (`financial_records."batchId"` already exists as INTEGER; blocked; `APPLY_FAILED` when bypassed) |
| Recovery | `R2 saas_twp6_5_financial_batches: recovery with its data present is refused by the script and changes nothing` (`P6_5_RECOVERY_REFUSED: financial batches present; roll forward instead`) · `R3 saas_twp6_5_financial_batches: recovered with neutral data (objects gone, history rolled back)` |

---

## 7. Guarded executor (REV-065, reused and extended)

### 7.1 What Phase 6 changed

- `guarded-executor.mjs`: **unchanged** since the baseline.
- `manifest.mjs`: five entries added. Each lists the objects the migration creates, the existing tables it `touches` (their pre-existing rows must be unchanged), and its own row-level preflight.
- `expected/`: five catalogs added (`saas_twp6_1` … `saas_twp6_5`).
- `executor-selftest.mjs` was extended:
  - `ALL` now has 11 migrations;
  - the seed has a job type, a stage template and a job ad with name lists, and an individually created financial record;
  - new scenarios: C6–C11, X16–X25, and R2 and R3 entries for Phase 6;
  - the K1 regular expression covers the Phase 6 object names.

### 7.2 Read-only preflight

The preflight is mandatory: there is no command-line switch to skip it (the bypass exists only as a self-test hook). It never writes. It has two parts:

1. **Generic shape check.** Every object the migration would create that already exists must have **exactly** the expected definition: column type, nullability and default; index definition; constraint definition; and, for an existing table, exactly the expected columns. An existing table may have a **subset** of the expected indexes and constraints (a `db push` base has no CHECKs), but none may be extra or different. Blocker: `OBJECT_EXISTS_WITH_OTHER_DEFINITION`.
2. **Row-level preflight of each Phase 6 migration** (`manifest.mjs`):

| Migration | Blocker codes |
|---|---|
| P6-1 | `DEPENDENCY_MISSING` (`notification_dedup_ledger` absent) |
| P6-2 | `DEPENDENCY_MISSING` (`job_types`, `job_ads`, `stage_templates`, `document_types`); `REFS_VIOLATE_CHECK` (rows from a partial earlier attempt that would violate the CHECK) |
| P6-3 | `DEPENDENCY_MISSING` (`profile_notes`, `tenants`, `users`); `REMINDERS_VIOLATE_CHECK` |
| P6-4 | `DEPENDENCY_MISSING` (`tenants`, `applicants`, `employees`, `users`); `APPOINTMENTS_VIOLATE_CHECK` |
| P6-5 | `DEPENDENCY_MISSING` (`tenants`, `users`, `financial_records`); `BATCH_COLUMN_TYPE_CONFLICT` (`batchId` exists but is not TEXT); `BATCH_REFERENCE_ORPHANED` (a `batchId` value without its batch); `FINANCIAL_BATCHES_VIOLATE_CHECK` |

The Phase 6 row-level blocker codes were **not** exercised by the self-test (§17). The generic shape check was exercised by X16–X25.

### 7.3 Conflict detection, and what the migrations alone do not detect

All ten Phase 6 conflict scenarios are blocked by the preflight, and the preflight changes nothing (catalog, rows and history compared before and after). With the preflight bypassed by the self-test hook, every run is still refused and rolled back:
- **`APPLY_FAILED`** for X16–X22, X24 and X25: the migration's own checks or a failing statement stopped it.
- **`VERIFY_FAILED`** for X23: the migration **committed its body without error**, and only the executor's exact catalog comparison refused it.

X23 shows the same class of gap that Phase 4 recorded for X3, X6 and X7 (`52` §3):
- Each migration adds a constraint only `IF NOT EXISTS` a constraint of that **name** exists, and its final block compares no CHECK definition.
- So a same-named CHECK with another definition is kept silently.
- By code reading, this applies to all nine Phase 6 CHECKs.
- It also applies to the P6-1 foreign keys, which P6-1's final block does not inspect.
- The name lookup in `pg_constraint` is not limited to the table. A same-named constraint on another table would also make the migration skip the `ADD CONSTRAINT`. The executor's catalog records the owning relation of each constraint and would report the difference. This case was **not tested** for Phase 6 constraints.

**Consequence.** Run the migrations through the executor, or at least its preflight. The security fixture's raw execution (Mode B, §9.1) is application-fixture evidence, not a substitute.

### 7.4 Guarded local execution

Fixed steps; each run stops at the first refusal, and every step is written to the evidence JSON:

1. **ENVIRONMENT.**
   - `--local-only` is given, and `NODE_ENV` is not `production`.
   - The host is loopback.
   - The database name matches `p<N>_val_*` or `tw_local_*`, or equals `--allow-db` (never a name matching `/prod/i`).
   - After connecting: the database is the named one, the server address is loopback or a unix socket, the session is writable, and the server version is ≥ 14.
2. **LOCK.** A session advisory lock: one executor per cluster. A second executor is refused (`EXECUTOR_LOCKED`), never queued.
3. **MANIFEST.**
   - A manifest entry and a committed expected catalog are required.
   - The file must have the single-transaction shape.
4. **HISTORY.**
   - An applied row with another checksum is refused (`MIGRATION_REWRITTEN`).
   - A matching applied row means "already applied": it is verified, not re-run.
5. **PREFLIGHT** (§7.2).
6. **APPLY.** `BEGIN`; `lock_timeout = 5s`; `LOCK "_prisma_migrations" IN SHARE ROW EXCLUSIVE MODE`; hash the pre-existing rows of the `touches` tables; run the body.
7. **VERIFY** (same transaction). The catalog of the migration's objects must equal the expected catalog exactly, and the pre-existing rows must be unchanged. Otherwise ROLLBACK (`VERIFY_FAILED`, `PRE_EXISTING_ROWS_CHANGED`).
8. **RECONCILE.**
   - Insert the `_prisma_migrations` row (checksum = sha256 of `migration.sql`) in the same transaction, and COMMIT.
   - Re-read the catalog after the commit (`POST_COMMIT_VERIFY_FAILED` on a difference).

Self-test evidence: `A1 all 11 migrations APPLIED_VERIFIED in order` and `A1 evidence records ENVIRONMENT, LOCK, MANIFEST, HISTORY, PREFLIGHT and APPLY+VERIFY+RECONCILE steps`.

### 7.5 Exact catalog verification

- `expected/<name>.json` is the exact catalog of each migration's objects:
  - each created table with all its columns, indexes and constraints;
  - each named index and constraint;
  - added columns.
- The catalogs are captured by `executor-selftest.mjs --capture` from a raw apply of all eleven migrations on the pre-Phase-4 base (`p5_val_golden`).
- The capture run (`selftest-E.log`) records `CAPTURE expected catalogs written from a raw apply on the pre-Phase-4 base`. The nine catalogs that existed before it were reproduced byte-identically (§1.6).
- The five Phase 6 catalogs are committed with their schema commits.
- Every apply, re-verification and recovery compares against them:
  - `I1 second run: every migration ALREADY_APPLIED_VERIFIED; catalog, rows and history unchanged`;
  - `D1 applied migration whose catalog drifted (CHECK dropped) is refused (APPLIED_BUT_CATALOG_DIFFERS)`;
  - `X14 exact verification failure (object removed before verify) rolls back the migration and records no history`;
  - `R4 re-apply after recovery: APPLIED_VERIFIED again and the catalog equals the first apply`.

### 7.6 Migration-history reconciliation

| Evidence | What it shows |
|---|---|
| `A1 history: one finished row per migration with checksum = sha256(migration.sql)` | All eleven, including the five Phase 6 migrations, are recorded once with Prisma's checksum |
| `A2 the executor records the same checksum as \`prisma migrate resolve --applied\`` | Checksum parity with Prisma. **The subject of A2 is a Phase 5 migration** (`saas_tw023_document_notification_mute`). The function is the same for every file (sha256 of `migration.sql`) |
| `H1 no history table without --allow-no-history is refused (HISTORY_TABLE_MISSING) and changes nothing` | No silent apply without history |
| `P1 db push base without --allow-no-history is refused` · `P1 db push shape: all 11 APPLIED_VERIFIED against the SAME expected catalogs (history: evidence only)` | On a base without `_prisma_migrations`, the run is recorded only in the evidence file, and only when explicitly allowed |
| `V1 an applied migration whose file no longer matches the recorded checksum is refused (MIGRATION_REWRITTEN)` | A recorded migration cannot be silently replaced. **The subject is a Phase 5 migration**; the code path is generic |
| Security fixture Mode B, B3 + B4 (§9.1) | Each Phase 6 folder migration followed by `prisma migrate resolve --applied <name>` is accepted, and the subsequent `prisma migrate deploy` exits successfully |

### 7.7 Guarded recovery through the executor

`--recover=<name> --confirm-maintenance=<name>`:
- requires an `APPLIED` history row (`RECOVER_NOT_APPLIED` otherwise);
- requires a catalog equal to the expected catalog (`RECOVER_CATALOG_DRIFT`);
- requires the confirmation (`MAINTENANCE_NOT_CONFIRMED`);
- sets `tempworks.recovery_confirmed` for the transaction only;
- runs the down body;
- verifies that every manifest object is gone (`RECOVER_VERIFY_FAILED`);
- sets `rolled_back_at` on the history row. It does not delete it.

All of this is one transaction. A refusal by the script (`RECOVER_REFUSED_BY_SCRIPT`) rolls everything back.

---

## 8. Executor self-test: 157 / 157

`node scripts/saas/migrate/executor-selftest.mjs --admin=<loopback admin URL>` was run against the scratch PostgreSQL 16 cluster (port 54600). Final run: `executor self-test: 157 passed, 0 failed` (`selftest-final.log`; JSON report `preP4Rev: "3802023"`). The earlier capture run had 158 checks; the only additional one is `CAPTURE expected catalogs written from a raw apply on the pre-Phase-4 base`. A line-by-line comparison of the two logs shows no other difference.

### 8.1 Synthetic upgrade fixtures

| Base | How it is built | Synthetic rows |
|---|---|---|
| `p5_val_base_old` (primary) | `prisma migrate diff --from-empty` of `backend/prisma/schema.prisma` at git revision `3802023` (pre-Phase-4), plus an empty `_prisma_migrations` | Tenant, agency, role, user, document type, employee, two documents, employment contract, applicant, profile note with attachment, unrelated system setting. Phase 6 additions: job type with `['P5 validation DT1', 'Unknown type']`; stage template with `['P5 validation DT1']`; job ad with `'["P5 validation DT1"]'`; individually created financial record (`Cash Advance`, 120.50 EUR) |
| `p5_val_base_push` (second shape) | `prisma migrate diff --from-empty` of the **current** schema (already has the Phase 6 tables, without CHECKs and partial indexes), the application's boot DDL for the outbox (taken from `prisma.service.ts`), no history table | Same seed plus one outbox row |
| Conflict databases `p5_val_x*` | Copy of the old base; the migrations before the one under test applied raw; then the conflicting object | — |

The database names use the `p5_val_` prefix (kept from Phase 5); the self-test refuses any other name. All databases are dropped at the end.

### 8.2 Checks by scenario

| Scenario | Checks | Covers |
|---|---|---|
| E1–E6 | 6 | Environment refusals: `E1 missing --local-only is refused before any connection` · `E2 non-loopback host is refused before any connection` · `E3 a database name that is not a disposable local name is refused` · `E4 NODE_ENV=production is refused` · `E5 --allow-db naming a production-like database is refused` · `E6 an unreachable local database is an error, never a success` |
| A1 | 5 | `A1 all 11 migrations APPLIED_VERIFIED in order` · `A1 pre-existing rows unchanged on their pre-existing columns` · `A1 history: one finished row per migration with checksum = sha256(migration.sql)` · `A1 evidence records ENVIRONMENT, LOCK, MANIFEST, HISTORY, PREFLIGHT and APPLY+VERIFY+RECONCILE steps` · `A1 catalog changed from the base (objects created)` |
| I1 | 1 | `I1 second run: every migration ALREADY_APPLIED_VERIFIED; catalog, rows and history unchanged` |
| C1–C5 | 19 | Phase 5 constraints and `C5 20 concurrent emitters of one reminder key: exactly one wins` (as in `57`) |
| C6, C7 | 13 + 2 | P6-1 (§2.8) |
| C8 | 10 | P6-2 (§3.8) |
| C9 | 9 | P6-3 (§4.8) |
| C10 | 11 | P6-4 (§5.8) |
| C11 | 7 | P6-5 (§6.8) |
| V1, D1, A2, L1, M1, H1 | 6 | Guards (§7). `L1 a second executor on the same cluster is refused (EXECUTOR_LOCKED) and changes nothing` · `M1 a migration without a manifest entry is refused (MANIFEST_ENTRY_MISSING)`. V1, D1, A2, L1 and H1 use Phase 5 migrations as subjects |
| X3–X15 (Phase 4/5) | 16 + 2 (X13) | Unchanged Phase 4/5 conflict scenarios |
| X16–X25 (Phase 6) | 20 | Ten Phase 6 conflict scenarios × (preflight blocks; bypass still refused and rolled back) |
| X14 | 1 | `X14 exact verification failure (object removed before verify) rolls back the migration and records no history` |
| R0–R4 | 2 + 1 + 11 + 9 + 1 | Recovery: `R0 setup: 11 migrations applied` · `R1 recovery without --confirm-maintenance is refused (MAINTENANCE_NOT_CONFIRMED) and changes nothing` · R2 (11: six Phase 6, four Phase 5, one BD-32) · R3 (eight migrations recovered in reverse order, plus `R3 after recovering Phases 6 and 5: their objects are absent and pre-existing rows unchanged`) · `R4 re-apply after recovery: APPLIED_VERIFIED again and the catalog equals the first apply` · `R0 pre-existing rows (pre-existing columns) identical to the base throughout` |
| P1 | 3 | `P1 db push base without --allow-no-history is refused` · `P1 db push shape: all 11 APPLIED_VERIFIED against the SAME expected catalogs (history: evidence only)` · `P1 db push shape: pre-existing rows (incl. an outbox row) unchanged` |
| K1 | 2 | `K1 no application source references the executor (never run at start-up)` · `K1 the boot DDL does not create any Phase 5 or Phase 6 object` |
| **Total** | **157** | 0 failed |

On P1's third check: the self-test's own snapshot covers ten data tables (`documents`, `document_types`, `employment_contracts`, `profile_notes`, `profile_note_attachments`, `system_settings`, `job_types`, `job_ads`, `stage_templates`, `financial_records`). The outbox row is covered by the executor's in-transaction row hash for TW-021, whose manifest `touches` the outbox. The run would otherwise have been refused with `PRE_EXISTING_ROWS_CHANGED`.

---

## 9. Security suite fixture and application-level tests

### 9.1 Fixture build (`suite-final.log`)

Lines quoted from the log; `…` marks omitted lines.

```text
Mode A — pure migration-path validation: empty database + prisma migrate deploy
  [EXIT 1] A: prisma migrate deploy on an empty database
    → migrate deploy exit 1; blocking migration: profile_notes
Mode C — DIAGNOSTIC ONLY: prisma db push schema for comparison (not used by tests)
  [ok] C: prisma db push (diagnostic comparison only)
Mode B — production-shaped compatibility fixture (tw_secfix_main)
  [ok] B1: prisma db push (base schema; repository fresh-DB recipe step 1)
  [ok] B2: hand-written SQL migrations (prisma/run-all-migrations.ts)
  …
  [ok] B3: execute folder migration saas_twp6_1_notification_reliability
  [ok] B3: migrate resolve --applied saas_twp6_1_notification_reliability
  [ok] B3: execute folder migration saas_twp6_2_document_requirement_refs
  [ok] B3: migrate resolve --applied saas_twp6_2_document_requirement_refs
  [ok] B3: execute folder migration saas_twp6_3_note_reminders
  [ok] B3: migrate resolve --applied saas_twp6_3_note_reminders
  [ok] B3: execute folder migration saas_twp6_4_appointments
  [ok] B3: migrate resolve --applied saas_twp6_4_appointments
  [ok] B3: execute folder migration saas_twp6_5_financial_batches
  [ok] B3: migrate resolve --applied saas_twp6_5_financial_batches
  [ok] B4: prisma migrate deploy (production entrypoint command)
  … booting the real server once (startup DDL + healAdditiveDrift)
  [ok] B5: real server boot completed and stopped
  [ok] B6: canonical seed (prisma/seed.ts: roles, permissions, owner tenant, platform admin)
  [ok] B7: permission sync (prisma/sync-permissions.ts)
  [ok] B8: deterministic security seed
Fixture status: qualified
```

- **Mode A** fails at the historical `profile_notes` migration. This is the **pre-existing** clean-chain failure recorded in `52` §6 and `57` §5. Repairing the historical chain is **outside the authorized scope**, and it was not repaired (§14).
- **Mode B** builds the application fixture:
  - `db push` of the current schema;
  - every folder migration, including the five Phase 6 migrations, executed on that base;
  - each recorded with `migrate resolve --applied`;
  - `prisma migrate deploy` (exit 0) and a real server boot.

  This exercises the application against the Phase 6 objects. It runs the SQL **without** the executor's preflight and exact verification (§7.3), so it is not catalog evidence.
- **Mode C** is diagnostic only. The log line `Schema diff (db push diagnostic vs production-shaped): +697 / -25 lines` is not analysed here.

### 9.2 Suite outcome in the same log

Lines quoted from the log; the zero-valued XFAIL, XPASS, SETUP_ERROR, INFRA_ERROR and BLOCKED lines are omitted.

```text
manifest: 703 declared / 703 executed / missing 0 / unexpected 0 / duplicates 0
PASS         697
FAIL         1
OBSERVED     5
  PROBLEM OUTCOME_FAIL: P6-REM-DUE-01: FAIL — undeclared security violation: [ONE_DISPATCH_EVENT] one DISPATCHED history entry
```

- The one failure is an application-level assertion on the reminder history of `P6-REM-DUE-01`. It is not a migration check.
- Commits `085b47a` ("reminder history records the version's delivery per channel") and `c695fed` ("deterministic reminder-history check") were made after this log was written.
- A suite result on the tree that contains them is **not part of the evidence for this document**.
- The log does not name the five `OBSERVED` outcomes.

### 9.3 Application tests that touch Phase 6 data structures

Files `backend/test/security/tests/48`–`52`. The table lists the tests whose subject is identity, idempotency, concurrency, preservation or reconciliation. The log in §9.2 gives counts (697 PASS, 1 FAIL, 5 OBSERVED), names only the failure (`P6-REM-DUE-01`) and does not name the OBSERVED outcomes. The individual outcome of the other tests listed here is therefore not visible in this evidence.

| Migration | Test ids | What they exercise against the new objects |
|---|---|---|
| P6-1 | `P6-DIGEST-INSTANCES-01`, `P6-DIGEST-CRASH-RESUME-01`, `P6-DIGEST-DELIVERY-OUTCOMES-01`, `P6-DIGEST-NO-REPEAT-01`, `P6-DIGEST-BOUNDED-01`, `P6-SUBJECT-CONTRACT-01`, `P6-SUBJECT-WORKFLOW-01` | Two instances create one run and send once; a dead worker's lease and cursor; delivery states; one e-mail per ledger key; concurrent contract and workflow scans emit once; the pre-ledger contract notification is honoured |
| P6-2 | `P6-DTREF-RENAME-01`, `P6-DTREF-LEGACY-NAMES-01`, `P6-DTREF-FAILCLOSED-01`, `P6-DTREF-DEDUP-01`, `P6-DTREF-RECONCILE-01` | References survive renaming; name-based sources keep working; unresolved entries fail closed; reconciliation (§9.4) |
| P6-3 | `P6-REM-DUE-01` (FAIL in this log, §9.2), `P6-REM-RETRY-01`, `P6-REM-LIFECYCLE-01`, `P6-REM-CONVERSION-01`, `P6-REM-AUDIT-01` | Two concurrent scans; crash inside the claim; once per version; the identity is kept through conversion; history and audit |
| P6-4 | `P6-APT-CONCURRENT-01`, `P6-APT-REMINDER-01`, `P6-APT-REMINDER-03`, `P6-APT-CONVERSION-01`, `P6-APT-CONVERSION-02`, `P6-APT-VISA-01` | Five concurrent submissions with one key give one appointment; four concurrent identical submissions with different keys give one; concurrent reminder scans; identity kept through conversion; `Visa.appointmentDate` preserved |
| P6-5 | `P6-BULK-COMMIT-01`, `P6-BULK-ROLLBACK-01`, `P6-BULK-AUDIT-FAIL-01`, `P6-BULK-IDEMPOTENCY-01`, `P6-BULK-IDEMPOTENCY-CONCURRENT-01`, `P6-BULK-LOCK-CONCURRENT-01` | Batch identity on every record; a failure leaves no batch, record or audit row and the key stays usable; a retry returns the committed batch; six concurrent identical submissions commit at most one batch |

### 9.4 P6-2 reconciliation (local data step)

`reconcile.mjs`:
- `--report` runs in a `READ ONLY` transaction that is rolled back.
- `--apply` requires `--local-only` and the executor's environment rules. It runs in one transaction under an advisory lock, inserts with `ON CONFLICT DO NOTHING`, skips sources that already have references, and rolls back if the MD5 of the three name lists changes.

| Evidence | Result |
|---|---|
| Scratch database `tw_local_p6r`, seed `recon_seed.sql` (soft-deleted type, case-insensitive duplicate type, soft-deleted source, unknown names, malformed JSON ad, ad without tenant, person of tenant `t2` on an ad of tenant `t1`) | `--report`: 5 sources, 11 entries: RESOLVED 3, TYPE_DELETED 1, AMBIGUOUS 1, UNRESOLVED 2, MALFORMED 1, DUPLICATE 3; `tenantConflicts` 1, `adsWithoutTenant` 1; 8 planned references |
| First `--apply` | `inserted: 8`, `historicalValuesUnchanged: true` |
| Second `--apply` | `inserted: 0`, `skippedAlreadyReferenced: 5`, `historicalValuesUnchanged: true` |
| `P6-DTREF-RECONCILE-01` (security fixture; individual outcome not visible in the cited log, §9.3) | Assertions `REPORT_CLASSIFIES`, `REPORT_TENANT_CONFLICT`, `REPORT_READ_ONLY`, `APPLY_NEEDS_LOCAL_ONLY` (refused with `LOCAL_ONLY_FLAG_MISSING`), `APPLY_ROWS`, `MALFORMED_KEPT`, `HISTORY_UNCHANGED`, `IDEMPOTENT`, `RECONCILED_RESOLVES` |

**Production reconciliation or backfill: not authorized, not run.**

---

## 10. Idempotency and concurrent integrity

| Migration | Idempotency | Concurrent integrity |
|---|---|---|
| All five (DDL) | `IF NOT EXISTS` throughout. Executor: `I1 second run: every migration ALREADY_APPLIED_VERIFIED; catalog, rows and history unchanged`. Applied over a base where the Phase 6 tables already exist: P1 and fixture Mode B | One executor per cluster: `L1 a second executor on the same cluster is refused (EXECUTOR_LOCKED) and changes nothing`. `lock_timeout = 5s`, and `_prisma_migrations` is locked during the apply |
| P6-1 | Unique slot, ledger and subject keys: C6 | `C7 20 concurrent emitters of one subject reminder key: exactly one wins` · `C7 10 concurrent claims of different runs: exactly one RUNNING`; application: `P6-DIGEST-INSTANCES-01`, `P6-SUBJECT-CONTRACT-01`, `P6-SUBJECT-WORKFLOW-01` |
| P6-2 | `C8 refs: an unresolved legacy entry accepted; reconciling it again refused (23505)`; reconciliation second apply inserts 0 (§9.4) | Database level: the two unique indexes. Two concurrent reconciliation runs: **not tested** (the apply takes a transaction-level advisory lock) |
| P6-3 | Delivery identity (reminder, version) on the subject ledger | Application: `P6-REM-DUE-01` (two concurrent scans; FAIL in the cited log on the history-entry count, §9.2), `P6-REM-RETRY-01`. No database-level concurrency check |
| P6-4 | `C10 appointment: one idempotency key per (tenant, creator) (23505); short keys refused (23514)` | Application: `P6-APT-CONCURRENT-01`, `P6-APT-REMINDER-01`. No database-level concurrency check |
| P6-5 | `C11 financial batch: one batch per (actor, idempotency key) (23505)` | Application: `P6-BULK-IDEMPOTENCY-CONCURRENT-01`, `P6-BULK-LOCK-CONCURRENT-01`. No database-level concurrency check |

A literal second execution of `migration.sql` with `psql` on a database where the same file already ran was **not** part of the Phase 6 evidence. The idempotency evidence is the executor path (I1) and the application of the SQL over pre-existing, same-shaped tables (P1, Mode B).

---

## 11. Data-preservation evidence

- **A1:** `A1 pre-existing rows unchanged on their pre-existing columns`. The ten data tables listed in §8.2 are compared by count and content hash on the pre-Phase-4 columns.
- **Executor guard.** Each Phase 6 apply hashed the pre-existing rows of its `touches` tables and would have refused on a change:
  - P6-2: `job_types`, `job_ads`, `stage_templates`, `document_types`;
  - P6-3: `profile_notes`, `tenants`, `users`;
  - P6-4: `tenants`, `applicants`, `employees`, `users`;
  - P6-5: `tenants`, `users`, `financial_records`.

  Every apply ended `APPLIED_VERIFIED`. P6-1 touches no existing table.
- **C11:** `C11 financial batch: the pre-existing financial record keeps batchId NULL and its values`.
- **Recovery and re-apply:** `R3 after recovering Phases 6 and 5: their objects are absent and pre-existing rows unchanged` and `R0 pre-existing rows (pre-existing columns) identical to the base throughout`.
- **Second shape:** `P1 db push shape: pre-existing rows (incl. an outbox row) unchanged`.
- **Reconciliation:** `historicalValuesUnchanged: true` on both applies; `HISTORY_UNCHANGED` in `P6-DTREF-RECONCILE-01`.
- **Application:** `P6-APT-VISA-01` (visa fields unchanged).

---

## 12. Safe recovery procedure and roll-forward guidance

### 12.1 Recovery (for a later, separately authorized operation)

1. Obtain a separate authorization. Recovery against a shared or production database is a production operation and is not authorized.
2. Put the application in **maintenance mode**: no writes. Stop every instance, including the digest, reminder and outbox workers.
3. Take a backup and record it.
4. Run the executor with `--verify` for the five migrations. Every migration must be `ALREADY_APPLIED_VERIFIED`. A drifted catalog is refused with `APPLIED_BUT_CATALOG_DIFFERS`, and recovery itself refuses it with `RECOVER_CATALOG_DRIFT`.
5. Recover in **reverse order**: `saas_twp6_5_financial_batches`, `saas_twp6_4_appointments`, `saas_twp6_3_note_reminders`, `saas_twp6_2_document_requirement_refs`, `saas_twp6_1_notification_reliability`. One call each:
   `node scripts/saas/migrate/guarded-executor.mjs --db=<url> --local-only --recover=<name> --confirm-maintenance=<name> --evidence=<file>`.
   The down scripts do not check other migrations. For example, P6-1's script does not check whether note or appointment reminders still exist, so the order is the operator's responsibility.
6. When a script refuses (`P6_<n>_RECOVERY_REFUSED: … roll forward instead`), **stop and roll forward**. Never delete the blocking rows to make the recovery pass.
7. The executor sets `rolled_back_at` on the history row and keeps it. Re-application then gives the same catalog (R4).
8. Do **not** run Phase 6 application code against a recovered schema.

Steps 4–7 were exercised only on `p5_val_r1` (R0–R4). Two variants were **not tested**:
- running `migration.down.sql` by hand with `psql`: it needs `SET tempworks.recovery_confirmed = '<name>'` in the same session, and the file must run without `-1`;
- marking the history row with `prisma migrate resolve --rolled-back`.

**Limit of the tool.** As written, the executor refuses any non-loopback host and any database name that is not a disposable local name or an explicit `--allow-db` without "prod". It cannot be pointed at a production database. A production procedure would need its own authorized tool or adaptation.

### 12.2 Roll-forward guidance

- **Apply refused before commit** (`PREFLIGHT_BLOCKED`, `APPLY_FAILED`, `VERIFY_FAILED`, `PRE_EXISTING_ROWS_CHANGED`). The transaction is rolled back, and no history row is written (X14, X16–X25). Resolve the reported conflict and run again. Do not edit `migration.sql`.
- **Applied, and a defect is found.** Write a **new** additive migration with its own manifest entry, expected catalog, guarded down script and authorization. An applied file is never edited: the executor refuses it (`MIGRATION_REWRITTEN`).
- **Applied, and its data exists.** The down scripts refuse by design. Correct forward with application code or a new migration.
- **Catalog drift on an applied database** (`APPLIED_BUT_CATALOG_DIFFERS`). Investigate the cause and restore the expected shape with a new, reviewed migration. Do not overwrite the expected catalog.

---

## 13. Recovery guarantees

These follow from the guarded down scripts quoted in §2.6, §3.6, §4.6, §5.6 and §6.6, and from the executor's recovery path. They hold only when recovery uses those scripts. They do not hold for a manual `DROP`.

| Protected | Guarantee | Evidence |
|---|---|---|
| Confidentiality protections | No Phase 6 down script touches `profile_notes` (including `isPrivate`), note access, document mute or tenant columns. BD-32's own guarded recovery still refuses while private notes exist | Down SQL (§2–§6); `R2 saas_bd32_unified_profile_notes: recovery with its data present is refused by the script and changes nothing` (`BD32_RECOVERY_REFUSED: BD-32 data present (private=1, …)`) |
| Financial history | P6-5's down script refuses while any batch exists or any record has a `batchId`. It never deletes or updates `financial_records` rows. It drops the column only when every value is NULL | `R2 saas_twp6_5_financial_batches: …`; `R3 after recovering Phases 6 and 5: their objects are absent and pre-existing rows unchanged` |
| Reminder identities | P6-1 refuses while a digest run, digest item or subject-ledger row exists. P6-3 refuses while a reminder or reminder event exists. P6-4 refuses while an appointment or appointment event exists. The Phase 5 document ledger stays protected by TW-021's script | R2 checks for P6-1 (×2), P6-3, P6-4; `R2 saas_tw021_notification_delivery_controls: …` (×2) |
| Required audit records | `profile_note_reminder_events` and `appointment_events` are covered by the refusals above. Batch and per-record audit rows are written to the existing audit log, which no Phase 6 down script touches | Down SQL; `64` |
| Atomicity | Down body, verification that the objects are gone, and the history update happen in one transaction. A refusal changes nothing | R1, R2 ("changes nothing" compares catalog, rows and history) |
| History | Recovery marks `rolled_back_at`; it never deletes a history row | Executor code (§7.7); R3 checks `rolled_back` |

---

## 14. Pre-existing chain failure and boot DDL

- `prisma migrate deploy` on an empty database still fails at the historical `profile_notes` migration (§9.1, Mode A). This is the failure recorded before Phase 4 (`52` §6). Repairing the historical migration chain is outside the authorized repair scope, and it was not attempted.
- The five Phase 6 migrations apply on both supported bases: the pre-Phase-4 base (A1, R4) and the Prisma-generated shape (P1, fixture Mode B).
- No Phase 6 object is created by start-up code (K1), and `prisma.service.ts` is unchanged since the baseline.

---

## 15. Remaining operational steps (not authorized)

1. Obtain a separate authorization for each production migration (`66`: "Not authorized … any production operation (migration, backfill, permission synchronization …)").
2. Prepare an authorized production-capable procedure (§12.1, limit of the tool), a backup, and a maintenance window.
3. Run the read-only preflight against the target, keep its report, and stop on any blocker. P6-1 requires TW-021 (Phase 5) to be applied first.
4. Apply `saas_twp6_1` → `saas_twp6_2` → `saas_twp6_3` → `saas_twp6_4` → `saas_twp6_5` through the guarded path, outside start-up, each recorded in `_prisma_migrations`. Measure lock duration on `financial_records` beforehand (§6.7).
5. Synchronize the `finance:bulk-create` permission (`prisma/seed.ts`, `prisma/sync-permissions.ts`; local fixture only so far, B6–B7). Production synchronization is not authorized.
6. P6-2: run `reconcile.mjs --report` against a copy of the data first. Review AMBIGUOUS, UNRESOLVED, TYPE_DELETED and MALFORMED entries, ads without a tenant, and tenant conflicts. Any apply is a backfill and needs its own authorization.
7. P6-1: check for a pending Phase 5 key `notifications.documentDigestDeferredUntil` before the switch-over. The new code no longer reads it (`62` §5.2).
8. Keep the evidence files: the files listed at the top of this document are in a session scratchpad and will not survive a cleanup. Copy them into a committed evidence location if they must be retained.

---

## 16. Unresolved historical-data cases

| Migration | Case | Status |
|---|---|---|
| P6-1 | E-mail reminders sent before Phase 6 have no `EMAIL` key in `notification_dedup_ledger` (`62` §2.2 quotes A2: "EMAIL remains unused"). Reading the design: the first scheduled digest after an upgrade will treat every e-mail reminder that is due at that time as not yet sent | Design consequence; no ledger backfill is authorized; **not tested** on upgraded data |
| P6-1 | A weekend deferral pending under the Phase 5 key `notifications.documentDigestDeferredUntil` is not executed by the new code (`62` §5.2, code reading) | Open |
| P6-1 | Pre-ledger reminders. In-app cut-over by `legacyNotificationExists()` exists for contracts and workflow deadlines. It is tested only for contracts (`P6-SUBJECT-CONTRACT-01`). E-mails sent before the ledger have no cut-over | Workflow cut-over and e-mail cut-over **not tested** |
| P6-2 | Entries reported AMBIGUOUS, UNRESOLVED, TYPE_DELETED or MALFORMED are kept with their `legacyValue` and fail closed. They need a human decision; nothing is guessed | Open; per-database review |
| P6-2 | Job ads without a tenant and people linked to another tenant's ad are reported, not corrected | Open; relates to BD-09 (pending, `66` §3) |
| P6-2 | A source that has not been reconciled and is then reconfigured through the API gets references by id. Its name list is rewritten to the current names (`NAME_LIST_IN_STEP`). The previous names are not kept as `legacyValue`, because the rows have `origin = CONFIGURATION` | Recommend report and reconcile before reconfiguring historical sources. Whether an audit row keeps the old list was not checked |
| P6-2 | A hard delete of a job type, job ad or stage template cascades to its references, including reconciled provenance. Job types are normally soft-deleted | By design |
| P6-3 | None: no reminders exist before Phase 6 | — |
| P6-4 | `visas.appointmentDate` values are not converted into appointments (BD-35: kept and never synchronized) | By decision |
| P6-5 | Financial records created before Phase 6 keep `batchId` NULL. Groups of records entered one by one cannot be identified as batches afterwards | No backfill; by design |

---

## 17. Not tested (gaps in the evidence)

1. Phase 6 row-level preflight blockers (`DEPENDENCY_MISSING`, `REFS_VIOLATE_CHECK`, `REMINDERS_VIOLATE_CHECK`, `APPOINTMENTS_VIOLATE_CHECK`, `BATCH_COLUMN_TYPE_CONFLICT`, `BATCH_REFERENCE_ORPHANED`, `FINANCIAL_BATCHES_VIOLATE_CHECK`). The X25 blocker list names `financial_records.batchId` twice, which is consistent with the generic blocker plus `BATCH_COLUMN_TYPE_CONFLICT`, but the check asserts only the generic code.
2. Same-named Phase 6 CHECKs with another definition, other than X23; same-named constraints on another table; P6-1 FKs with another definition (§7.3).
3. `RECOVER_CATALOG_DRIFT`, `RECOVER_NOT_APPLIED` and `POST_COMMIT_VERIFY_FAILED` refusals.
4. V1, D1, A2, L1, H1 and X14 with a Phase 6 migration as subject (they use Phase 5 subjects; the code paths are generic).
5. A raw second `psql` execution of a Phase 6 `migration.sql` on an already-migrated database.
6. Database-level concurrency for P6-2 (parallel reconciliation), P6-3, P6-4 and P6-5. Their application-level concurrency tests are listed in §10.
7. DDL concurrent with application writes, and lock duration on production-sized tables.
8. An upgrade from a Phase 5 database with realistic data (including existing ledger, outbox and notification rows) through to the first digest run.
9. Manual recovery with `psql` and `prisma migrate resolve --rolled-back`.
10. The security suite on the final tree (after `085b47a` and `c695fed`). The cited log has one failure, `P6-REM-DUE-01`.
11. The partial `--only` reconciliation is covered by `P6-DTREF-RECONCILE-01`; a reconciliation of a full realistic data set is not.

---

## 18. Observations from reading

- **Displaced doc comment (corrected).** The Phase 6 insertion had placed the existing doc comment `/// Document types required for a workflow stage to be completed` above the new `DocumentRequirementRef` model. It was moved back above `WorkflowStageRequiredDoc` during the gate work; the diff against the baseline now has no removed or moved line (330 added lines, 0 removed, per `git diff --numstat`). Documentation only; the schema is unaffected.
- **C9 and C10 hard-delete checks are not isolated.** They assert SQLSTATE 23503 only. The seeded rows also have pre-existing foreign keys pointing at them (for example `employment_contracts` → `employees`, `profile_notes.createdById` → `users`), which could raise the same code. The `ON DELETE RESTRICT` rule of each new FK is established by the exact catalog (`… ON DELETE RESTRICT`) and by the migrations' own `confdeltype = 'r'` checks, not by these delete attempts alone. The checks that delete a reminder or appointment with history (`C9 reminder: a reminder with history cannot be hard-deleted (23503, RESTRICT)`, `C10 appointment: an appointment with history cannot be hard-deleted (23503, RESTRICT)`) and a batch with records are isolated: those rows are referenced only by the new tables.
- **Idempotency scopes differ.** The financial batch key is unique per **actor**: (`actorId`, `idempotencyKey`). The appointment key is unique per **tenant and creator**: (`tenantId`, `createdById`, `idempotencyKey`). Both match the migrations and `63` / `64`.
- **Naming.** The self-test still uses the `p5_val_` database prefix, and its synthetic ids are `p5val-*` / `p6val-*`.
