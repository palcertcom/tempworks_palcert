# 101 — Additive-only database development policy (production database preservation)

| | |
|---|---|
| Status | **BINDING. Mandatory architectural decision of the product owner, 2026-12-16.** Applies to the current release and to all future development. Permanent: it can only be changed by a new, explicit written decision of the product owner. |
| Supersedes | The R1 reconciliation path (`99`) as a release mechanism: **R1 is NOT APPROVED**. Decisions A-1 … A-13 (`99` §5) are **NOT APPROVED** as a migration package. F-1 … F-11 (`100`) stay in force only where they comply with this policy; their redesign is in `102` §8. |
| Replacement path | **AO-1 — Additive-only release path.** Analysis and design: `102` (phase AO-1A, revision 2), generated tables: `102A`, report: `103`. Implementation phases AO-1B … are **not authorized**; each needs its own authorization. |
| Scope | Every database object and every row that exists in the production database at the time of an upgrade (a "pre-existing object" / "pre-existing row"). |
| Revision 1 of AO-1A (2026-12-16) | The rules DB-01 … DB-07 and §3/§4 are **unchanged**. §5 (the gate) is made more precise after the product owner's review of `6cf2ef6`: exact SHA-256 data fingerprints, the microsecond check, the orphan identity check, negative controls for every prohibited operation, the legacy start-up assessment, rollback tests and evidence tiers. Revision 1 proposed one exception (AO-D13, a refuse-only payroll write-fence trigger on five pre-existing tables). |
| Revision 2 of AO-1A (2026-12-16) | The rules DB-01 … DB-07 are **unchanged**. The product owner **rejected AO-D13**: no exception exists. §3.1 records the decision and the design rule that follows from it for foreign keys. §5 is updated: trigger and FK identity, relationship inventory, start-up replay of the compatibility rollback build. |

## 1. Decision

The existing production database is **authoritative**. The application, the Prisma schema, the backend, the release tooling and all future work **adapt to the production database**, never the other way round.

- Every existing field stays exactly as it is.
- New fields and new tables are allowed when they do not change existing data, existing definitions, existing relationships or existing behaviour.

## 2. Rules DB-01 … DB-07

| Id | Rule |
|---|---|
| **DB-01** | Existing production fields are **immutable** during upgrades. |
| **DB-02** | Existing production data must be **preserved exactly** during upgrades. |
| **DB-03** | New functionality must use **additive structures** or **application-level compatibility adapters**. |
| **DB-04** | Existing constraints, relationships, indexes and ENUM definitions must be **preserved**. |
| **DB-05** | **No** automatic data cleanup, backfill or destructive schema synchronization. |
| **DB-06** | Every future release must pass an **automated additive-only compatibility gate** (§5). |
| **DB-07** | Production execution always requires a **separate, explicit operational authorization**. |

## 3. Permanently prohibited for every pre-existing object

**Tables and columns**
- `DROP TABLE`, `DROP COLUMN`, `RENAME TABLE`, `RENAME COLUMN`.

**Column definitions**
- Changing a data type.
- Changing a `VARCHAR` length.
- Changing numeric precision or scale.
- Changing timestamp precision.
- Converting `timestamptz` ↔ `timestamp`.
- Converting `uuid` ↔ `text`.
- Changing nullability, defaults or generated expressions.

**Keys, constraints, indexes**
- Changing primary keys or foreign keys, including `ON DELETE` / `ON UPDATE`.
- Removing, renaming or replacing constraints or indexes.
- Adding a constraint or index whose rule applies to existing columns, existing rows or existing behaviour (§4).

**ENUM types**
- Changing an ENUM definition.
- Reordering ENUM values.
- Adding new labels to an existing ENUM type.

**Other objects**
- Changing sequences or identity.
- Modifying triggers, views or functions.
- Introducing triggers that change existing data or behaviour.
- Modifying roles, grants or ownership.

**Data**
- Automatic data cleanup or historical backfills.
- Reassigning historical tenant ownership or normalizing historical data.
- Deleting, overwriting or reconstructing historical records.
- Automatically inserting "missing" historical rows (for example settings or reference rows).

**Process**
- Modifying migration history: changing historical migration files or checksums, falsely marking migrations as applied, or `prisma migrate resolve` against a real database.
- Destructive database synchronization: `prisma db push`, `prisma migrate reset`, `prisma migrate dev` against anything but a local throwaway database.
- Automatic schema modification at application start-up.

### 3.1 Product-owner decisions recorded in revision 2 of AO-1A

- **AO-D13 (explicitly rejected).** "No trigger exception is granted. Do not introduce new triggers, rules, policies or other database interception mechanisms on existing tables." This applies specifically to `attendance_records`, `documents`, `financial_records`, `financial_record_deductions` and `financial_record_attachments`, and to every other pre-existing table. No other mechanism that silently changes existing database behaviour may replace it.
- **Design rule R-FK-1 (`102` §4.3).** A PostgreSQL foreign key installs internal triggers on both the referencing and the referenced table (`102` §0.8.1). AO-1 therefore creates **no foreign key whose referencing or referenced table is pre-existing**; foreign keys are used only between two new tables, `ON DELETE RESTRICT ON UPDATE RESTRICT`. All other references are application-enforced. The product owner is asked to confirm that AO-D13 is meant to cover these internal triggers (AO-D19); until then the stricter reading applies.
- **AO-D17 (rejected as proposed).** No restriction of document names is introduced; the compatibility rollback build removes the legacy start-up deletion instead.

Existing data must stay unchanged during deployment and migration. Normal, authorized application operations after deployment keep working according to the existing business rules. For example, a user may still edit a record through the application.

## 4. Permitted (subject to review and compatibility testing)

**Allowed structures**
- Adding new columns to existing tables: preferably **nullable without a default**.
- Creating new tables, new independent ENUM types, and new sequences for new objects.
- New indexes for new functionality.
- Constraints only on new structures: new tables, or new columns whose rule involves only the new columns.
- Relationships between new tables.

**Conditions**
- A new default must not change the interpretation of existing records.
- New fields are **never auto-populated** on historical records. A `NOT NULL DEFAULT` on an existing table fills every historical row, so it is not used. The application supplies the default when it reads a NULL.
- An index build on a large existing table must be reviewed for locking.

**Foreign keys from a new structure to an existing table**
These need a **written compatibility assessment** (`102` §4.4, `102A` F, assessed one by one). Under §3.1 none is proposed: an FK touching a pre-existing table installs triggers on it. Any future proposal must show that the foreign key does not silently:
- prevent existing permitted deletions;
- cascade-delete history;
- modify existing records;
- change update behaviour;
- break the old application version.

If an additive design cannot meet a requirement:
1. Stop that change.
2. Present the alternatives.
3. Request a separate decision.

Tenant isolation, authorization, integrity and security must never be weakened.

## 5. Mandatory compatibility gate (DB-06)

Every release, and every CI run that touches migrations or the Prisma schema, must pass the automated **additive-only compatibility gate**. Its design is in `102` §11.

1. **Immutable baseline.** The gate compares the database **before and after** the migration, on a synthetic production-shaped database built from the committed compatibility baseline.
   - Every pre-existing object must be identical in name, data type and native type.
   - It must also be identical in length, precision, scale, timestamp precision, time-zone semantics, nullability and default.
   - It must also be identical in primary key, foreign keys and referential actions, unique and check constraints, and index definitions (`pg_get_indexdef`, validity, partial predicate).
   - It must also be identical in ENUM labels and order, sequences, triggers, views and functions.
   - **Ownership and privileges** are compared **relatively** (no change by the migration). The committed baseline cannot establish production owners, ACLs, default privileges or roles: the production backups are taken with `pg_dump --no-owner --no-privileges` and restored with `--no-owner --no-acl`. These items are marked **UNVERIFIED** until confirmed under a separate DB-07 authorization. Local owners and grants are never treated as production evidence.
2. **Exact data comparison.** Every original column of every original row is compared, in its exact database text representation.
   - **SHA-256** fingerprints with unambiguous framing: `N;` for NULL, `V<octet length>:<text>;` otherwise. One hash per row, keyed by the primary key, plus a per-table digest. Fixed session settings (`DateStyle`, `IntervalStyle`, `TimeZone`, `extra_float_digits`, `bytea_output`).
   - **Microsecond preservation**: the set of sub-millisecond timestamp values of every table is compared separately. No millisecond truncation. No canonical projection that could hide a change.
   - **No automatic population**: every new column on a pre-existing table is NULL on every pre-existing row, and row counts of pre-existing tables are unchanged.
   - **Orphan identity**: each historical orphan keeps its primary key, its dangling reference value and its row hash. No orphan is repaired, fabricated or deleted.
   - No table is excluded because a migration expects to modify it.
   - Migration history: `_prisma_migrations` rows and checksums and the historical migration files are byte-identical. AO migrations are recorded only in their own additive history table.
3. **Static SQL review.** The gate refuses:
   - destructive SQL;
   - statements outside the approved additive specification;
   - dynamic SQL (`EXECUTE`, `format(...)`) that is not individually reviewed;
   - any drift from the approved additive specification;
   - a new constraint or index that involves a pre-existing column, unless it is individually approved (for example, the `notification_email_outbox (status, "notBefore")` index is refused);
   - any foreign key whose referencing or referenced table is pre-existing (§3.1), and any foreign key between new tables outside the approved list;
   - any trigger, rule, policy, event trigger or function (§3.1);
   - object names reserved by the old application's start-up code;
   - privilege, ownership and role statements;
   - start-up DDL in the new application's source.
4. **Negative controls.** Every prohibited operation of §3 has a negative control that must fail the gate. A negative control that does not fail is itself a gate failure.
5. **Rollback build.** The gate starts the protected compatibility rollback build (`102` §16) against the upgraded database (no start-up change at all is accepted) and records what the unmodified old image would do. It runs rollback confidentiality, payroll and authorization tests: data created by the new application must not become readable or writable beyond its rules when the rollback build runs.
5a. **Trigger, FK and relationship identity.** The complete trigger set of every pre-existing table (internal triggers included) and every foreign key touching a pre-existing table are identical before and after; the foreign keys between new tables equal the approved relationship inventory.
6. **Concurrent index builds.** A failed `CREATE INDEX CONCURRENTLY` is detected (`INVALID` index). Recovery drops and rebuilds only that new index, never a pre-existing one.
7. **Evidence tiers.** Gate reports state, for every result, whether it rests on synthetic evidence, restored-backup evidence or unverified production metadata. Unverified items are never reported as passed.
8. **Fail closed.** Any unexpected modification of an existing object, any unexpected data modification, or any unauthorized operation **fails** the gate. There is no bypass switch.

## 6. Process rules for developers and agents

- Start from the **production-shaped compatibility baseline**, never from the development baseline, when designing schema changes.
- Write every new migration as a plain additive SQL file. Never generate it with `prisma migrate dev` / `migrate diff` against production-shaped definitions without reviewing every statement. The Prisma diff of the current schema against production contains destructive statements (`102` §7.2).
- A historical migration file is never changed.
- The 14 pending migrations of the Software 2 branch are **not** an approved AO-1 package. AO-1 needs a new, reviewed set of additive migrations (`102` §5, §14).
- Never connect to production, request production credentials or use production data. Production execution needs DB-07 authorization.
- Document every new structure, its compatibility assessment and its gate evidence in the release documents.

## 7. Where this policy is recorded

| Place | What |
|---|---|
| this document | the binding policy |
| `102`, `102A` | AO-1A analysis and design (classification, alternatives, gate design, phases) |
| `08` §4 | decision register: DB-01 … DB-07 (decided), AO-D1 … AO-D18 (open) |
| `95`, `96`, `97`, `99`, `100` | status banners: R1 not approved, the 14 migrations not to be executed, AO-1 replaces R1 |
| `/CLAUDE.md`, `/AGENTS.md` | development instructions for people and coding agents |
| `PROGRESS.md` | §6.16 and change log |
