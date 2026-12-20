# AGENTS.md — development instructions for TempWorks

These instructions apply to every person and every coding agent working in this repository. `CLAUDE.md` contains the same rules.

## 1. Binding database policy: STRICT ADDITIVE-ONLY (DB-01 … DB-07)

The existing **production database is authoritative**. The application, `backend/prisma/schema.prisma`, the backend, the release tooling and all future work adapt to it. Full policy: `docs/software2-improvements/101-ADDITIVE-ONLY-DATABASE-POLICY.md`. Analysis and design of the release path AO-1: `docs/software2-improvements/102-AO-1A-ADDITIVE-ONLY-ANALYSIS.md`.

| Id | Rule |
|---|---|
| DB-01 | Existing production fields are immutable during upgrades. |
| DB-02 | Existing production data must be preserved exactly during upgrades. |
| DB-03 | New functionality uses additive structures or application-level compatibility adapters. |
| DB-04 | Existing constraints, relationships, indexes and ENUM definitions are preserved. |
| DB-05 | No automatic data cleanup, backfill or destructive schema synchronization. |
| DB-06 | Every release passes the automated additive-only compatibility gate. |
| DB-07 | Production execution always requires a separate, explicit operational authorization. |

### Never do this to an existing table, column, constraint, index, ENUM, sequence, trigger, view, function, role or grant

**Tables and columns**
- `DROP` or `RENAME` a table or column.

**Column definitions**
- Change a type, length, precision, scale or timestamp precision.
- Convert `timestamptz` ↔ `timestamp` or `uuid` ↔ `text`.
- Change nullability, a default or a generated expression.

**Keys, constraints, indexes**
- Change a primary key or a foreign key, including `ON DELETE` / `ON UPDATE`.
- Add a foreign key to an existing column.
- Remove, rename or replace a constraint or index.
- Add uniqueness or checks over existing columns.

**ENUM types**
- Change, reorder or add labels to an existing ENUM.

**Other objects**
- Change a sequence or identity.
- Change a trigger, view or function.
- Add any trigger, rule, policy or other interception mechanism to an existing table (AO-D13 rejected; no exception). A foreign key counts: it installs internal triggers on both tables (`102` §0.8.1).
- Change a role, a grant or an owner.

**Data**
- Back-fill, clean up, normalize, re-stamp tenants, delete, overwrite or reconstruct historical rows.
- Auto-insert "missing" settings or seed rows into an existing table.

**Process**
- Edit a historical migration file, or change a migration checksum or the history.
- Run `prisma db push`, `prisma migrate reset` or `prisma migrate dev` against anything but a local throwaway database.
- Run `prisma migrate resolve --applied` against a real database.
- Run DDL or data repair at application start-up.

### Allowed (with review and the compatibility gate)

**Structures**
- New tables, new independent ENUM types, new sequences for new objects.
- New **nullable, default-less** columns on existing tables. Never `NOT NULL DEFAULT` on an existing table: it fills historical rows. The application supplies defaults on read.
- New indexes for new functionality.
- Constraints on new structures only.

**Foreign keys**
Only between two **new** tables, `ON DELETE RESTRICT ON UPDATE RESTRICT`, and only if listed in the relationship inventory (`102A` F). No foreign key whose referencing or referenced table already exists (rule R-FK-1, `101` §3.1). References to existing tables are enforced in the application (`102` §4.4, §17).

**When the additive way cannot work**
Stop, present the alternatives, and ask for a decision.

## 2. Status of the release path

- **R1 reconciliation is NOT APPROVED.** Decisions A-1 … A-13 are **NOT APPROVED**. Do not run `backend/scripts/release/reconcile-production-schema.mjs plan|apply` against any real or restored production database. Its spec and self-tests are kept only for traceability.
- The 14 pending migrations of the Software 2 branch (`saas_p7a_1_…` … `saas_p7a_rbac_1_…`) are **not** an approved AO-1 package. They must never be executed against production or a restored production copy. AO-1 needs new, reviewed additive migrations (`102` §5, §14).
- AO-1 phases after AO-1A (analysis) each need explicit authorization.
- The unmodified `1a0280f` image is **not** an approved rollback target; only the protected compatibility rollback build is (`102` §16). Extension payroll locks stay disabled until separately approved (`102` §9.7).

## 3. Operational restrictions (always)

- Never connect to production, request production credentials or use production data. Use synthetic, isolated local PostgreSQL fixtures (18.3 and 16).
- Never deploy, merge PR #1 or change `main` without explicit instruction.
- Never weaken tenant isolation, authorization or security controls.
- Never send real notifications or e-mails. Use synthetic data only.
- Never commit secrets, `backend/reports/`, or `gate-evidence/`.
- Keep personal data out of commits, logs and evidence.

## 4. Working practice

- Schema design starts from the **production compatibility baseline** (`102` §0.2, §11.1), not from the development baseline (`backend/prisma/release/baseline/`, which was built with `prisma db push` and differs from production).
- Every new migration is a hand-written additive SQL file. Review every statement against `101` §3/§4. Never take generated Prisma SQL unreviewed: today the Prisma diff of `schema.prisma` against production contains `DROP TABLE` and `DROP COLUMN` statements (`102` §7.2).
- `schema.prisma` must match production exactly:
  - `@map` / `@@map`;
  - native types (`@db.Timestamptz(6)`, `@db.Uuid`, …);
  - production nullability and defaults (`dbgenerated`).
  
  Domain rules that production does not encode (ENUM-like TEXT, defaults for NULL) live in application adapters and DTO validation.
- Relationships without a database FK in production are enforced in the application:
  - parent (and owner chain) locked `FOR SHARE`, then ownership and authorization re-read at the write point (`102` §17); `FOR KEY SHARE` alone is not enough;
  - dependants handled explicitly in the parent-delete transaction (`102` §8.3).
- Release gate: `bash backend/scripts/ci/release-gate.sh <step>`. The `additive-compat` step (`102` §11) is mandatory once implemented (phase AO-1B).
