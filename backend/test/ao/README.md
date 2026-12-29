# AO-1 synthetic database qualification

The local gate implements the **database and scoped application tests** of [design 102](../../../docs/software2-improvements/102-AO-1A-ADDITIVE-ONLY-ANALYSIS.md) against Tier S. The [policy](../../../docs/software2-improvements/101-ADDITIVE-ONLY-DATABASE-POLICY.md) and [object and relationship lists](../../../docs/software2-improvements/102A-AO-1A-APPENDICES.md) govern the SQL.

Use a full Git checkout including historical commit `1a0280fc614f187a886001e6b44f0248120d24d4`. Install both lockfiles under Node 22, compile the backend with its generated application client and provide Playwright, Chromium and PostgreSQL server binaries under /usr/lib/postgresql. Use a separate disposable checkout and no inherited database credentials. Run each major separately. The existing throwaway runner selects the highest installed major. The supported test majors are 16 and 18.

```bash
bash backend/scripts/ci/release-gate.sh additive-compat
```

The gate creates its own loopback cluster with a random password and port. There is no database argument. It runs the existing Tier S construction recipe, including the inverse drift fixture and 13 synthetic history rows. Before taking the snapshot it creates one synthetic dangling reference in each of six relationships. These setup operations never form part of the AO SQL. No R1 plan, R1 apply or pending development migration runs. The normal entry point is started only against the synthetic database, where it must refuse startup.

## What a pass means

- Verify the old migration manifest, the exact three SQL files, the object list, the separate Prisma file and every intermediate catalog fingerprint. The checked-in lock records test expectations for the two synthetic fixtures. Review changes to it separately from SQL changes. Its hashes detect drift and do not convey approval.
- Preserve the 88 original relations including migration history. Recheck original column projections, nulls, timestamp fractions, row multiplicity, orphan keys, internal triggers and sequence state after each of 94 commands. The first two files run transactionally. Five indexes on the old tables run concurrently outside a transaction. Only three independent AO history records persist. A verified replay in the same lab performs no writes. Unknown or partial state fails closed. No repair or recovery tool for an external database is provided.
- Validate 24 new tables, 312 fields, 20 optional additional columns and ten restrictive foreign keys. Check the 84 application reference endpoints separately. Temporary data tests roll back. The two-connection tests verify lock conflicts and release. The separate HTTP tests below exercise API authorization.
- Generate a separate Prisma client in a disposable directory, read all 111 models, and require an empty Prisma diff. The additional partial unique index on documents.docId must remain represented alongside the unconditional unique index. No Prisma diff SQL is executed.
- Require the exact 249 input and 228 output diagnostics from the existing application guard. Report every original finding and the 22 newly visible differences. The separate Tier S verifier reads the catalog, history and data in a read-only transaction. The existing application guard continues to reject the fixture.

## Release remains on hold

43 original diagnostics disappear. Of the other 206, 128 preserve native definitions, one keeps the vehicle event store separate, 40 require application integrity checks, nine do not add indexes on old columns, 14 are development-only migrations, 13 use separate storage and one is the financial batch reference. The newly visible 22 cover 16 application references, four restrictive FKs, reminder exclusivity and nullable note source. The JSON log gives per-object evidence. The raw R2 diagnostic count is never a deployment override.

## Isolated application checks

The gate generates a second client from `application.prisma` under a temporary directory. It uses the mapped names and physical types, checks every model and binds only to the lab. The original R2 readiness gate still fails on this fixture. The separate coverage report links all 228 diagnostics to their catalog checks and application decisions. A diagnostic is not an end-to-end test.

The test restores the migrated fixture into ao_lab_16 or ao_lab_18, creates synthetic credentials and mounts only the candidate controllers. The ordinary entry must refuse an absent or wrong epoch even when the 228 keys match. It must start with the verified build approval in the synthetic fixture. See [119](../../../docs/software2-improvements/119-AO1-ORDINARY-ENTRY.md).

- Exercise HTTP authentication, two tenants, user and membership revocation, note privacy, contract and notification reads, a workflow stage deletion and all eight attendance write routes. Verify restrictive history, dependent deletions and assignment unlinking with rollback on a mismatched owner.
- Test the single-edge action helper on 40 temporary PostgreSQL column projections using the installed data types. Confirm that unrelated rows and nulls survive and that count mismatches roll back. Only five edges are wired to the stage deletion route. It re-reads dependencies after taking the parent lock. Two-connection tests use live lock waits for cascade, unlink, restriction and retention. History-bearing parent deletion and transitive cascades require their own ownership and F-2 review. No general-purpose delete endpoint is exposed.
- Payroll tests cover locked and released states using real blockers on two connections in each build. Extension locks are test fixtures and their activation routes remain unmounted. The runtime write filter limits supported Prisma operations and named raw SQL writes. It relies on the reviewed code and is not a general SQL sandbox.
- Check both pinned role catalogs through the permission resolver in rolled-back transactions. The full development security suites are separate and use different databases.
- AO_BROWSER=1 in the gate runs Playwright against the live HTTP APIs before, during and after recovery. Render the actual React ProfileNotesList with the normal API module in read-only mode for employees and historical candidate notes. No API response is mocked. Attachments are withheld. The integrated candidate shows authorized one-off reminders read-only. CRB keeps these endpoints unmounted and does not expose the full SPA.
- Inventory direct Prisma calls, potential relationship impact, raw statements and dynamic calls separately. Counts from writers.mjs are a static review aid. Some paths are unmounted and nested writes can require manual review.

## Recovery rehearsal

The build script reads the historical schema and note DTO from Git, applies a required privacy choice and bundles only the recovery dependency graph. The historical entry point, candidate module, scheduled jobs, control tooling and deployment scripts are excluded. Build a separate artifact from the backend directory into a new empty folder.

```bash
node test/ao/build-crb.mjs .ao-crb-rehearsal
```

Compare the printed SHA-256 with the isolated test log (application.recovery.artifact) and an independent build from the recovery branch. The checksum detects drift and is not a signature. Only the test harness launches the separate process, using IPC and a loopback database with a synthetic epoch. It still needs the pinned runtime dependencies. The included control files are verification inputs. Never run the supplied SQL against an existing installation.

Populate all 24 new tables with synthetic fixtures. Close the writer, restore both custom and plain backups into fresh databases within the throwaway cluster, compare the catalog and data and then switch NEW → CRB → NEW. Check the protected startup, the tables modified by authorized recovery writes, preservation of the 22 non-control tables, and visibility after return.

## Remaining validation

The limited candidate and recovery builds cannot serve as general release images. The application-wide writer and deletion review, finance and permanent deletion flows, attachment handling, complete recovery coverage, operational admission and independent baseline validation remain open under design 102 sections 14–17. The full application, security and browser suites still require a successful AO startup. Preserve the original readiness guard, the active Prisma schema and the disabled report engine. No release approval is implied.

## Customer additions

[Scope and limits](../../../docs/software2-improvements/115-AO1-CUSTOMER-EXTENSIONS.md). The prior counts apply before the extension. On the restored AO lab only, extensions.mjs checks the six additional tables and their indexes, verifies replay and preserves existing rows. The complete restored fixture contains 118 tables. Read the 117 models in the extended projection, then compare both dump formats and check the 22 original non-control additions plus the six new tables through recovery.

The HTTP scenarios include denied requests, stale changes, financial confirmation replay and document-type revocation. The suite waits for the normal throttle window before financial tests. Chromium also mounts the isolated CompanyTools component against the actual application. This is a separate test from the read-only note panel. The default build keeps the new controls hidden. The separate lab shell mounts them as described below.

## Integrated R2 checks

See [116](../../../docs/software2-improvements/116-AO1-R2-INTEGRATION.md). The customer actions are now also mounted in the real SPA in the lab build. The normal entry remains a negative control. The separate AppModule test composition requires the same catalog and history checks, an exact reviewed diagnostic set and a pinned read projection. The generation step creates only a disposable query client. Do not use the logical relation graph as a migration input.

The new path and its return from CRB use the integrated module graph. The old one-off reminders use the owner's visible note store and a read-only history projection. Recurrences are separate. The screen test checks the weekly reminder lifecycle and absence of unqualified one-off writes. The runtime exercises synthetic private reminder and history access as the author, a different same-tenant user and a foreign user. The independent CRB only sees its restricted feature set. Read `application.fullApplication` and `application.r2` separately. The former launches the ordinary distribution and the latter uses the programmatic composition. Both retain the restricted writer set.

## Review of relationship-sensitive writers

[117](../../../docs/software2-improvements/117-AO1-WRITE-QUALIFICATION.md) defines the evidence levels and command restrictions. The same `additive-compat` step checks the pinned source inventory, representative native writes under rollback, blocked unscoped calls, lock waits during authorization revocation and real tenant login. With browser checks enabled, the integrated SPA starts at the company login form. Do not store credentials in the evidence or replace the normal readiness check with this lab runner.

## Additional PG18 layout

Run `bash backend/scripts/ci/release-gate.sh additive-ordered-18` from the repository root in addition to the reference gates. The command rebuilds the synthetic tables in the reviewed order and repeats the acceptance and independent recovery exercises. See [120](../../../docs/software2-improvements/120-AO1-ORDERED-18.md) for the expected profiles, preflight limits and mandatory holds.
