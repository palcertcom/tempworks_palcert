# 52 — Phase 4 Migration Validation (local only)

| Field | Value |
|---|---|
| Migrations | `saas_tw006_contract_termination_document`, `saas_bd32_unified_profile_notes`, `saas_tw005_document_procurement` (each with `migration.down.sql`) |
| Authorization | TW-006-SCHEMA, BD-32, TW-005-SCHEMA (`53`): local implementation and validation on isolated synthetic databases **only** |
| Preflight | `backend/scripts/saas/phase4/phase4-preflight.mjs` (read-only, loopback only) |
| Validation | `backend/scripts/saas/phase4/migration-validation.mjs` → **99 / 99 PASS** (`evidence/phase4/migration-validation.json`; re-run at the final tree: 99 / 99) |
| Backfill | `backend/scripts/saas/notes/stage-notes-backfill.mjs` (BD-32 history; loopback only, dry run by default) |
| Environment | Disposable PostgreSQL 16 on 127.0.0.1:54400, databases `p4_val_*`, synthetic rows only |

**A locally successful migration is not authorization to run it against production.**
- No production database was contacted.
- No production migration or backfill was run, and none is authorized.
- No startup "heal" step was added for these objects: the application does not create them on boot.
- The validation does not rely on `prisma db push` alone: each migration is applied as SQL to a migrate-built base **and** to a db-push-built base.

## 1. Rules all three follow

- **Additive only.** No existing column, row, constraint or enum value is changed or removed. `DocumentStatus` is unchanged; the TW-005 migration and the preflight both verify this.
- **Idempotent.** Every object is created with `IF NOT EXISTS` or a catalog check, so the migration is safe on a migrate-built database and on a `prisma db push` database that already has the objects under the same names.
- **One transaction.** Each migration runs in `BEGIN … COMMIT`. A final `DO` block verifies the resulting shape and raises if it is wrong, which rolls everything back.
- **No data movement.** Historical contracts stay unlinked, existing notes keep their values through column defaults, and no procurement rows are created.
- **Recovery.** `migration.down.sql` removes exactly the objects the migration created, in reverse order.
- **Not rewritten.** No previously recorded migration was edited. The SEC-35 migration is unchanged.

## 2. The SQL and the reason for each object

### 2.1 `saas_tw006_contract_termination_document` (TW-006-SCHEMA)

| Object | Definition | Reason |
|---|---|---|
| Column | `employment_contracts."terminationDocumentId" TEXT NULL` | The approved structured link to the independent termination document. Nullable with no default: historical rows stay NULL |
| Unique index | `employment_contracts_terminationDocumentId_key` on (`terminationDocumentId`) | One termination document belongs to at most one contract. NULLs are distinct, so history is allowed |
| Foreign key | → `documents(id)` `ON DELETE SET NULL ON UPDATE CASCADE` | The link points at a real document. A purge of the document clears the link and keeps the contract |
| CHECK | `employment_contracts_termination_not_contract_doc_chk`: `terminationDocumentId IS NULL OR documentId IS NULL OR terminationDocumentId <> documentId` | The termination document can never be the contract document. This is the original bug: a termination upload overwrote the contract's document |
| Verification `DO` block | Column shape, index definition, FK delete rule | Fails the transaction if a same-named object of another shape exists |

### 2.2 `saas_bd32_unified_profile_notes` (BD-32)

| Object | Reason |
|---|---|
| `profile_notes."isPrivate" BOOLEAN NOT NULL DEFAULT false` | Stage notes carry privacy. Existing profile notes become explicitly non-private, which is their current behaviour |
| `"sourceType" TEXT NOT NULL DEFAULT 'PROFILE'` + CHECK in (`PROFILE`, `WORKFLOW_STAGE`) | Distinguishes profile notes from stage notes in one store |
| `"sourceStageNoteId" TEXT` + **UNIQUE** index | Stable provenance to the original stage-note id. UNIQUE makes carry-over idempotent and prevents duplicates |
| `"workflowAssignmentId"`, `"workflowProgressId"` (indexed), `"workflowStageId"`, `"workflowStageName"` + CHECK (a `WORKFLOW_STAGE` note has a progress id) | Preserve the workflow stage and progress source, and the stage name as it was at the time |
| `"originalOwnerType" "ProfileNoteOwner"`, `"originalOwnerId" TEXT` (indexed) + CHECK (both or neither) | BD-33: the first owner is recorded when a note moves to the employee |
| `"deletedById" TEXT` | Who soft-deleted the note. Notes are never physically deleted |
| `profile_note_attachments."deletedAt" TIMESTAMP(3)`, `"deletedById" TEXT` | Attachments become soft-deletable. Before, removing one was a physical delete |
| Verification `DO` block | Column types and nullability, and that the provenance index is UNIQUE |

No foreign keys were added to the provenance columns. A stage note's progress or assignment can be removed later, and the note must survive that with its provenance values intact.

**Correction to record.** The migration's header comment names the backfill as `scripts/saas/notes/stage-notes-backfill.sql`. The script is `stage-notes-backfill.mjs`. The comment is deliberately **not** edited, so that the migration file stays byte-identical to the version that was validated.

### 2.3 `saas_tw005_document_procurement` (TW-005-SCHEMA)

| Object | Reason |
|---|---|
| Enum `"DocumentProcurementStatus"` (`REQUESTED`, `APPLIED`, `IN_PROGRESS`, `RECEIVED`, `CANCELLED`) | Exactly the five approved states. Separate from `DocumentStatus`, which is not touched |
| Table `document_procurements` (11 columns: `id`, `tenantId` NOT NULL, `ownerType` `"EntityType"`, `ownerId`, `documentTypeId`, `status`, `note`, `createdById`, `updatedById`, `createdAt`, `updatedAt`) | The separate persistence model. `tenantId` is NOT NULL, so every row has an owning tenant |
| Unique (`ownerType`, `ownerId`, `documentTypeId`) | One tracking row per person and document type |
| Index `tenantId` | Tenant-scoped reads |
| FK `documentTypeId` → `document_types` `ON DELETE RESTRICT` | A document type in use cannot be deleted silently |
| CHECK `ownerType IN ('APPLICANT','EMPLOYEE')` | Only people are tracked (an applicant row covers lead and candidate) |
| Verification `DO` block | 11 columns, 5 enum values, the unique index, and **`DocumentStatus` still has 5 values** |

## 3. Preflight (read-only gate)

`phase4-preflight.mjs --db=<loopback url> [--out=]`:
- runs in a `REPEATABLE READ READ ONLY` transaction that is rolled back;
- exits 0 when clear, 1 on blockers, 2 on usage error;
- refuses any non-loopback host.

| Kind | Codes |
|---|---|
| Catalog conflicts (same name, another shape) | `COLUMN_EXISTS_WITH_OTHER_SHAPE`, `INDEX_NAME_TAKEN_WITH_OTHER_DEFINITION`, `CONSTRAINT_NAME_TAKEN_WITH_OTHER_DEFINITION`, `ENUM_EXISTS_WITH_OTHER_VALUES`, `NAME_TAKEN_BY_ANOTHER_OBJECT`, `TABLE_EXISTS_WITHOUT_COLUMN`, `TABLE_EXISTS_WITH_EXTRA_COLUMNS`, `TYPE_MISSING`, `TABLE_MISSING` |
| Row conflicts with the new constraints | `DUPLICATE_TERMINATION_LINK`, `DANGLING_TERMINATION_LINK`, `TERMINATION_EQUALS_CONTRACT_DOCUMENT`, `DUPLICATE_STAGE_NOTE_PROVENANCE`, `UNKNOWN_SOURCE_TYPE`, `STAGE_NOTE_WITHOUT_PROGRESS`, `ORIGINAL_OWNER_HALF_SET`, `DUPLICATE_PROCUREMENT_ROWS`, `PROCUREMENT_OWNER_TYPE_INVALID`, `PROCUREMENT_DOCUMENT_TYPE_MISSING` |
| Invariants | `DOCUMENT_STATUS_CHANGED`, `ENTITY_TYPE_INCOMPLETE` |
| Attention (not blocking) | `STAGE_NOTES_NOT_YET_UNIFIED` (historical stage notes waiting for the backfill), `PROCUREMENT_ROWS_PRESENT` |

**The preflight is a mandatory step.** Scenarios X3, X6 and X7 (§5) show three conflicts that the migrations **do not detect by themselves**:
- **X3:** a CHECK named `employment_contracts_termination_not_contract_doc_chk` with another definition. The migration's `IF NOT EXISTS` keeps the foreign definition.
- **X6:** a `DocumentProcurementStatus` enum with five other labels. The value count still matches.
- **X7:** a `document_procurements` table whose `status` is TEXT. The column count still matches.

The preflight blocks all three. Any separately authorized application must run the preflight first and stop on a blocker.

## 4. Stage-notes backfill (BD-32 history)

`stage-notes-backfill.mjs --db=<loopback url> [--apply] [--out=]`:
- **Without `--apply`** it only reports, in a read-only transaction that is rolled back.
- **With `--apply`** it inserts the copies in one transaction. The rules are in `51` §1.1.
- **Output** is counts and ids only, never note text.
- **Host check:** it refuses any non-loopback host before connecting (exit 2).

**Production backfill: not authorized, not run.**

## 5. Validation scenarios (99 checks, all PASS)

The old schema comes from git revision `3802023` (`prisma migrate diff --from-empty`). A db-push variant comes from the current schema. Synthetic rows are seeded through a catalog-driven helper.

| Scenario | What it proves | Result |
|---|---|---|
| **U1** upgrade, migrate-built base | Preflight clear. The three migrations apply in order. **Every pre-existing row is unchanged** (count + content hash of every pre-existing column, 8 tables). All objects are present. `DocumentStatus` is unchanged. No contract linked automatically. Existing notes are non-private `PROFILE` notes. No procurement rows. Every new constraint refuses its violation (23514 / 23505 / 23503 / 22P02). FK SET NULL keeps the contract | 24 / 24 |
| **U2** upgrade, db-push-built base | The same checks on the db-push shape. The resulting catalog is **identical** to U1 | PASS |
| **I1** idempotency | A second run of all three succeeds and changes nothing (catalog + rows) | PASS |
| **R1** recovery | The three down scripts in reverse order. Catalog back to the pre-migration state. Rows unchanged. Preflight clear. Re-apply gives the migrated catalog again | 5 / 5 |
| **X1 – X8** conflicts | Each conflict is blocked by the preflight, and the preflight writes nothing (row hashes compared). X3, X6, X7: the migration alone does not detect it (recorded, §3) | PASS |
| **C1** concurrency | 8 concurrent procurement rows for one owner/type: one wins, 7 unique violations. Two contracts linking one termination document: one wins | 2 / 2 |
| **B1** backfill | Dry run reports 3 to migrate (1 to an employee) and 1 not migratable (no author), and writes nothing. Apply inserts 3, the source is unchanged, all fields are preserved, deleted stays deleted, private stays private, converted-candidate notes go to the employee with the original owner kept. A re-run inserts nothing. Refuses a non-loopback database | 12 / 12 |
| **K1** clean chain | `prisma migrate deploy` on an empty database, recorded | see §6 |

**Before / after counts:**
- every pre-existing table has the same row count and the same content hash before and after the migrations, and after recovery;
- new rows appear only where a scenario writes them deliberately (constraint checks, backfill).

## 6. Pre-existing clean-chain failure (reported, not repaired)

`prisma migrate deploy` on an **empty** database fails at the first folder migration, `profile_notes`, with `ERROR: relation "users" does not exist` (P3018).
- This is the same failure as before Phase 4: the repository's fresh-database recipe is `db push` followed by the hand-written SQL migrations.
- The security fixture records it as Mode A `[EXIT 1]` and builds the production-shaped database through that recipe (`49` §1).
- Phase 4 does not repair it, as instructed.

The three new migrations apply cleanly on both supported bases (U1, U2), and through the security fixture's Mode B (folder migration + `migrate resolve --applied` + `migrate deploy`).

## 7. Recovery procedure (for a later, separately authorized application)

1. Put the application in **maintenance mode** (no writes), as in `47` for SEC-35.
2. Take a database backup and record it.
3. Run the preflight against the target and keep its report. Stop on any blocker.
4. To recover, run `migration.down.sql` of the migrations to remove, in **reverse** order:
   - (a) `saas_tw005_document_procurement` (drops the table and the enum; **procurement data is lost**, so export it first);
   - (b) `saas_bd32_unified_profile_notes` (drops the new columns; **carried copies of stage notes keep their rows but lose provenance and privacy**, so recover only before the backfill or after exporting);
   - (c) `saas_tw006_contract_termination_document` (drops the link; the termination documents themselves remain as ordinary documents).
5. Mark the migrations as rolled back in `_prisma_migrations` (`prisma migrate resolve --rolled-back <name>`).
6. Run the Phase 4 preflight again. It must report clear, so that re-application is possible (R1).
7. **Do not** deploy Phase 4 application code against a recovered schema. The code expects the new objects.

Steps 1–7 were exercised only on `p4_val_*` databases (R1). They have not been run anywhere else.

## 8. Historical-data limitations

- **TW-006.** Historical terminations recorded before Phase 4 overwrote or replaced the contract's document link. That history cannot be reconstructed automatically, and no automatic linking is authorized. `scripts/saas/tw006/termination-link-report.sql` lists candidates read-only, for a reviewed manual remediation.
- **BD-32.** Until the backfill is authorized and run, historical stage notes stay in `candidate_stage_notes` and are read through the union view (`51` §1.2). Stage notes whose author no longer exists can never be carried (no author is invented). They remain readable in the legacy table.
- **TW-005.** No historical procurement data exists. Tracking starts empty.
- **Unstamped tenants.** Documents and notes whose tenant stamp is NULL count as "of the person's tenant" (`50` §5). The tenant backfill is BD-09, which is pending.
