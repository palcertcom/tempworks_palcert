# CLAUDE.md — TempWorks development instructions

Read and follow `AGENTS.md`: the rules there are binding for Claude as well. The essentials are repeated here.

## Binding database policy: STRICT ADDITIVE-ONLY

The **production database is authoritative**. Code and `backend/prisma/schema.prisma` adapt to it.
- Policy: `docs/software2-improvements/101-ADDITIVE-ONLY-DATABASE-POLICY.md` (DB-01 … DB-07).
- Analysis and design: `docs/software2-improvements/102-AO-1A-ADDITIVE-ONLY-ANALYSIS.md`.

- **DB-01** Existing production fields are immutable during upgrades.
- **DB-02** Existing production data is preserved exactly during upgrades.
- **DB-03** New functionality uses additive structures or application-level adapters.
- **DB-04** Existing constraints, relationships, indexes and ENUM definitions are preserved.
- **DB-05** No automatic cleanup, backfill or destructive schema synchronization.
- **DB-06** Every release passes the automated additive-only compatibility gate.
- **DB-07** Production execution always needs a separate, explicit operational authorization.

### Never, for any pre-existing object or row

**Schema**
- Drop, rename, retype or resize anything.
- Change precision, nullability, a default or a generated expression.
- Change a PK, an FK or a referential action. Add an FK to an existing column.
- Remove, rename or replace a constraint or index.
- Change or extend an existing ENUM.
- Change a sequence, trigger, view or function.
- Add any trigger, rule, policy or other interception mechanism to an existing table (AO-D13 rejected). A foreign key counts: it installs internal triggers on both tables.
- Change a role, a grant or an owner.

**Data**
- Back-fill, clean up, re-stamp tenants, delete or overwrite historical rows.
- Auto-insert missing settings or seed rows.

**Process**
- Edit a historical migration or its checksum.
- Run `prisma db push`, `migrate reset` or `migrate dev` outside a local throwaway database.
- Run `migrate resolve --applied` on a real database.
- Run start-up DDL.

### Allowed, after review and the gate

- New tables and independent ENUMs.
- **Nullable, default-less** new columns (no `NOT NULL DEFAULT` on existing tables).
- Indexes for new functionality.
- Constraints on new structures only.
- FKs only between two new tables (`RESTRICT`/`RESTRICT`, listed in `102A` F). No FK whose referencing or referenced table already exists (R-FK-1); those references are enforced in the application (`102` §17).

If the additive way cannot meet a requirement: stop, present the alternatives, and ask.

## Release-path status

- **R1 reconciliation: NOT APPROVED.** A-1 … A-13: NOT APPROVED. Never run R1 plan/apply against a real or restored production database.
- The 14 pending `saas_*` release migrations are **not** an approved AO-1 package. Never execute them against production or a restored production copy.
- Each AO-1 phase after AO-1A needs its own authorization.
- The unmodified `1a0280f` image is not an approved rollback target (only the compatibility rollback build, `102` §16). Extension payroll locks stay disabled until separately approved.

## Always

- No production connection, production credentials or production data. Use synthetic local PostgreSQL fixtures only (18.3 and 16).
- No deployment, no merge of PR #1, no change to `main` without explicit instruction.
- Never weaken tenant isolation, authorization or security.
- No real notifications. Never commit secrets, `backend/reports/` or `gate-evidence/`.
