# AO-1A evidence (analysis only)

Evidence for `102` (phase AO-1A, additive-only analysis) and the generated tables in `102A`.
- **Synthetic data only.** Everything here was produced on throwaway local PostgreSQL 18.3 clusters.
- **No production system, production credential, production data or restored production copy was used.**
- These tools are analysis instruments. They are **not** release tooling and are not part of any gate.

| File | Content |
|---|---|
| `tools/fixture-lib.mjs` | `driftStatements` / `seed`, copied verbatim from `backend/scripts/release/tests/reconciliation-selftest.mjs` (the R1 self-test fixture; F-1 there proves the drifted catalog equals the spec's BEFORE state = the observed production catalog) |
| `tools/lib.mjs` | statement splitter (dollar-quote aware), full catalog reader (`fullCatalog`), exact data fingerprint (`tableData`): prototypes for the `102` §11 gate |
| `tools/analyse.mjs` | builds the production-shaped database, seeds synthetic rows (incl. sparse NULL rows and the six orphan relationships), compares it with `expected-schema.json`, executes the 14 release migrations statement by statement on a copy and records every catalog and data effect |
| `tools/prisma-diff.mjs` | `prisma migrate diff` from the production-shaped database to `backend/prisma/schema.prisma` (read-only introspection) |
| `tools/generate_appendix.py` | final A–F classification and the tables of `102A` |
| `fixture.json` | server version, seed summary, sparse-row and orphan-row results |
| `prod-shaped-catalog.json` | production-shaped catalog in the `readCatalog` format (87 tables) |
| `prod-shaped-full-catalog.json` | the same database in the full `fullCatalog` format (ownership, ACLs, sequences, ENUM order, …) |
| `old-vs-new.json` | 475 differences production-shaped → `expected-schema.json` |
| `statements-classified.json` | 295 statements: SQL, observed catalog changes, observed data changes, class, assessment |
| `data-before.json`, `data-after-summary.json` | exact data fingerprints of the 87 original tables before; tables whose original rows changed after all 14 migrations (`system_settings` only, the 12 inserts) |
| `post-run-catalog.json` | catalog after executing the 14 migrations on the synthetic production shape |
| `prisma-diff-prod-to-schema.{sql,txt}` | Prisma's diff: 354 statements, including 5 `DROP TABLE` and 17 `DROP COLUMN` |

## Reproduce (Linux, local PostgreSQL server binaries under `/usr/lib/postgresql/<ver>/bin`)

Run from `docs/software2-improvements/evidence/ao-1a/tools/`, with the backend dependencies installed (`backend/node_modules`).

1. Run the analysis:

   ```bash
   node analyse.mjs /tmp/ao-1a-out
   ```

2. Run the Prisma diff:

   ```bash
   node prisma-diff.mjs /tmp/ao-1a-out
   ```

3. Generate the appendix tables:

   ```bash
   python3 generate_appendix.py /tmp/ao-1a-out
   ```

`generate_appendix.py` writes `102A.md` and `statements-classified.json` into the output directory. Run against this directory, it reproduces `../../102A-AO-1A-APPENDICES.md` byte for byte.
