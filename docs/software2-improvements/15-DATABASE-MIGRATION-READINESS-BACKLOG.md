# 15 — Database Migration Readiness Backlog (REV-014)

| Item | Value |
|---|---|
| Phase | 1.0-R (corrective slice) |
| Status | **Backlog only.** No production migration was repaired and `schema.prisma` was not changed in this slice ("Do not repair production migrations or modify Prisma schema in this slice"). |
| Source of evidence | Fixture builder `backend/test/security/fixture/build.mjs`, run on a dedicated, disposable PostgreSQL 16 instance (`09` §2); evidence in `test/security/.work/evidence/` (git-ignored, regenerated on every run) |
| Related | `09` §2 (fixture modes), `10` §6 (fixture findings), `13` §6 (REV-014 remediation) |

The suite does **not** claim production equivalence. The test fixture is a *production-shaped compatibility fixture*: the closest reproducible approximation of a production schema that the repository can build from source. Each difference this slice could detect is listed below, together with the test groups it affects.

---

## 1. The three fixture modes (kept separate)

| Mode | Database | Purpose | Used by tests | Result in the final Phase 1.0-R run |
|---|---|---|---|---|
| **A — pure migration-path validation** | `tw_secfix_migrate` | `prisma migrate deploy` on an empty database, exactly as `docker-entrypoint.sh` runs it | **No** | **Fails.** Exit 1 at the first folder migration, `profile_notes` (`P3018` / `42P01 relation "users" does not exist`). 0 migrations applied. |
| **B — production-shaped compatibility fixture** | `tw_secfix_main` | The repository's own fresh-database recipe (`scripts/dr/drill/drill.sh`, `scripts/ci/image-checks.sh`), then the real `migrate deploy`, the real server boot and the canonical seed | **Yes (only B)** | **`qualified`**: one folder migration is *not* recorded as applied (MIG-02), and attendance results are qualified (§3) |
| **C — diagnostic `db push`** | `tw_secfix_dbpush` | Plain `prisma db push`, used only as a diff baseline against B | **No** | Built; +616 / −10 schema lines differ from B (FIX-02) |

## 2. Fixture integrity rule (what changed from Phase 1.0)

Phase 1.0 followed the repository recipe literally: every folder migration was executed and then **recorded as applied (`migrate resolve --applied`) regardless of whether its SQL had failed**. The reviewer correctly identified this as hiding a failed migration.

Phase 1.0-R applies this rule instead (`fixture/postconditions.mjs`, `fixture/build.mjs` step B3):

1. If a folder migration's SQL **succeeds**, it is recorded as applied.
2. If it **fails**, every postcondition declared for it in `MIGRATION_POSTCONDITIONS` is checked independently with SELECT-only queries:
   - **all hold** → recorded as applied, reported as a *documented exception* (`verified-postconditions`);
   - only postconditions with an explicit `impact.effect = 'qualify'` fail → **not** recorded as applied; the affected areas are **QUALIFIED**, and a post-run SELECT must prove the tests never created data that the missing object would have constrained. If that post-run check fails, the runner fails;
   - anything else, or no postconditions declared → **not** recorded as applied; the affected test areas are **BLOCKED** and the fixture is `degraded`. Tests in a blocked area are reported as `BLOCKED`, which is not an acceptable outcome, so the runner exits non-zero.
3. A later `migrate deploy` failure (B4) that is caused by a migration left unrecorded in B3 is linked to that root cause, not reported as a separate unexplained failure.
4. Startup-DDL errors during the real server boot (B5) are mapped to tables, and through `TABLE_AREAS` to test areas.
5. After the build, each area's schema preconditions (`AREA_PRECONDITIONS`) are verified. A missing object blocks the area.

The fixture status is one of `ok`, `qualified`, `degraded` or `failed`. The runner only proceeds on `ok` or `qualified`.

## 3. Failures in the final build and the test groups they affect

| ID | Step | Failure | Postconditions | Fixture decision | Affected test groups | How results are presented |
|---|---|---|---|---|---|---|
| **MIG-02** | B3 | `saas_phase249_attendance_locked_period_tenant` fails when executed: `relation "attendance_locked_periods_tenant_year_month_key" already exists` | 4 of 5 hold: the `tenantId` column, `tenantId` index, absence of the old global `(year, month)` unique, and the tenant-aware unique on exactly `("tenantId", year, month)`. **Fails:** the partial unique index `attendance_locked_periods_global_year_month_uq` (`WHERE "tenantId" IS NULL`) is absent. | **Not recorded as applied.** Fixture `qualified`. | `attendance` (6 + 3 Phase 1.0-R tests) | Every attendance result carries `qualifiedBy: B3:saas_phase249…` in `test-results.json`. Post-run check: `attendance_locked_periods` is empty after the run, so no tested request could have depended on the missing index. Passed. |
| MIG-02 (consequence) | B4 | `prisma migrate deploy` exits 1 because `saas_phase249…` is pending and fails again | — | Linked to B3 (`causedBy`); not a separate root cause | attendance | as above |
| **FIX-01** | B5 | Startup DDL: `null value in column "updatedAt" of relation "finance_transaction_types" violates not-null constraint` (non-fatal; the server starts) | — | `no-tested-area` | none (finance is not covered by the suite) | Listed as a qualification with no affected area |
| **MIG-01** | Mode A | `migrate deploy` cannot build a database from empty | — | Mode A is validation only; Mode B uses the recipe | none directly; affects every fresh install and DR drill | Recorded in `fixture-build.json` → `modeA` |
| **FIX-02** | Mode C vs B | `schema.prisma` ≠ production-shaped schema (+616 / −10 lines) | — | Diagnostic only | none (tests use B) | `schema-diff-C-vs-B.diff` |

**Root cause of MIG-02 (static analysis of the migration SQL).** The migration guards its constraint creation with `IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'attendance_locked_periods_tenant_year_month_key')`. In the recipe, `db push` (B1) has already created an object with that name as a **unique index**, not as a constraint, because `schema.prisma` declares `@@unique([tenantId, year, month])`. The guard therefore does not see it. `ADD CONSTRAINT … UNIQUE` then collides on the relation name, the transaction (`BEGIN … COMMIT`) rolls back, and step 4, the partial unique index for NULL-tenant rows, is never created. The file header says "Idempotent", but it is not idempotent against a `db push` base.

**Production relevance (unverified).** Whether production has the partial index depends on how production reached its current schema. This cannot be determined without read-only access to the production catalogue, which this slice did not have and must not obtain. Until then, the invariant "at most one global lock per (year, month)" may not be enforced by the database in some environments.

## 4. Backlog (proposals; none implemented)

Priority: **P1** blocks reliable fresh installs or DR; **P2** is a correctness gap; **P3** is hygiene. Every item needs review and product-owner approval before implementation, and every schema-changing item needs a production catalogue comparison first (read-only, by an authorised operator).

| ID | Priority | Item | Proposed approach | Verification | Dependencies |
|---|---|---|---|---|---|
| MRB-01 | P1 | **Baseline migration** so that `migrate deploy` can build an empty database (MIG-01) | Generate a baseline from the production-shaped schema (Mode B), mark it applied in existing environments with `migrate resolve` (no DDL), and keep folder migrations incremental after it | Mode A of this fixture must reach `ok`; the DR drill must use `migrate deploy` only | Read-only production catalogue diff (MRB-05); product-owner approval of the schema process change |
| MRB-02 | P1 | Make `saas_phase249_attendance_locked_period_tenant` idempotent against a `db push` base (MIG-02) | A **new** forward migration, not an edit of the applied one: check `to_regclass()` for the index name as well as `pg_constraint`, and create the partial index `…_global_year_month_uq` with `IF NOT EXISTS` outside the failing statement | B3 reports `applied`; the fifth postcondition holds; attendance no longer qualified | MRB-05 (does production already have the index?) |
| MRB-03 | P2 | Startup DDL for `finance_transaction_types` fails on a fresh database (FIX-01) | Supply `updatedAt` (or a column default) in the seed/startup DDL statement | B5 boot log free of DDL errors | Finance owner review (TW-026 area) |
| MRB-04 | P2 | Reconcile `schema.prisma` with the production-shaped schema (FIX-02), e.g. global vs per-tenant uniques on `employees` | Align `schema.prisma` with what migrations and startup DDL produce, so that `prisma migrate diff` becomes a trustworthy drift signal | Mode C vs B diff limited to documented, intended objects | MRB-01, MRB-05 |
| MRB-05 | P1 | **Read-only production catalogue comparison** | An authorised operator exports `pg_dump --schema-only` (no data) from production, or runs the SELECT-only postcondition queries of `fixture/postconditions.mjs`, and compares the result with Mode B | Written comparison; no write access, no data export | Operator authorisation; this suite never connects to production |
| MRB-06 | P2 | Move boot-time DDL and `healAdditiveDrift` (120/120 statements applied on a fresh database, FIX-03) into migrations | Each heal statement becomes an explicit migration; heal remains a no-op safety net | Heal applies 0 statements after `migrate deploy` | MRB-01 |
| MRB-07 | P3 | Hand-written SQL migrations (`prisma/migrations/*.sql`, 28 files, run by `run-all-migrations.ts`) live outside Prisma's history | Fold them into the baseline (MRB-01) or into tracked migrations | `_prisma_migrations` describes the full schema | MRB-01 |
| MRB-08 | P3 | Keep the fixture rule in CI | Run the fixture builder in CI on a disposable database; fail on `degraded`/`failed` | CI job | Phase 1.1 CI work |

## 5. What the suite does and does not claim

- It **does** claim that every Phase 1.0-R result was produced against Mode B on a fresh, dedicated, disposable instance, with each deviation listed in §3 and in `fixture-build.json`.
- It **does not** claim that Mode B is identical to production. Unknowns include: migrations or manual changes applied only in production, production data volumes and legacy rows, production configuration flags (`09` §4.1), and the presence of the partial index from MIG-02.
- Results for the **attendance** area are **qualified** by MIG-02. Results for other areas depend on none of the failures above.

## 6. Phase 6 update (`65`, `67` §2, §8)

- **Unchanged.** MIG-01 (Mode A still fails at `profile_notes`), MIG-02, FIX-01 (`qualification B5:finance_transaction_types` still in the fixture log), FIX-02 (schema diff now +697 / −25 lines), FIX-03 and MRB-01 – MRB-08 are unchanged; none was repaired (the authorization forbids repairing the historical chain in Phase 6).
- **Five new folder migrations** (`saas_twp6_1` – `saas_twp6_5`), each with a guarded `migration.down.sql`, a manifest entry and an expected catalogue; validated locally only (`65`). Twelve folder migrations are now pending for production, in the order of `67` §8.1.

| ID | Priority | Item | Proposed approach | Verification | Dependencies |
|---|---|---|---|---|---|
| MRB-09 | P1 | `backend/docker-entrypoint.sh` runs `prisma migrate deploy` on every container start unless `SKIP_MIGRATIONS=1` (L-1) | Deploy the release image with `SKIP_MIGRATIONS=1` until each pending migration's preflight has passed; apply migrations as a separate, authorized step | Release runbook check; staging rehearsal (`67` §9) | Phase 7 authorization |
| MRB-10 | P1 | No production-capable migration tool: the guarded executor, the Phase 4 preflight and the document-type reconciliation refuse non-loopback hosts (L-2) | Decide the production execution mechanism (`67` §8.4) | Staging rehearsal | Phase 7 authorization |
| MRB-11 | P2 | Document-type requirement reconciliation (`reconcile.mjs --report`) must run read-only on a production copy before `saas_twp6_2` is relied on | Read-only report; resolve ambiguous and unresolved names by decision, not by guess | Report attached to the release record | BD-09 |
