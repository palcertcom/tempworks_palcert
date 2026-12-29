# AO-1 · Service qualification and R2 startup

This increment extends [the 195-site review](117-AO1-WRITE-QUALIFICATION.md). It provides a service-level test for each of the 172 sites that had no associated HTTP command family. The ordinary deployment stays on hold. Nothing here grants an additional HTTP write permission, changes a migration, enables a scheduler, or switches engines.

## What counts as a hit

1. The gate checks all 195 source identities, operation types, method digests and physical tables against the pinned inventory. Three digests refer to the same workflow note deletion method. Its row lock now reads the public visibility constant on the AO projection.
2. The test derives the required 172 identities from the original family flags. A scenario calls the compiled Nest service with a synthetic principal. Real Prisma delegates perform the mutations inside the rollback transaction. The tracer resolves the compiled stack to the TypeScript line using its build source map. A fixture write, unrelated method, zero-row result, or expected refusal earns no credit.
3. Every accepted event must have the exact operation, table and site. The test fails on any missing site or unexpected scenario error. The evidence lists one positive witness per site in `application.services.cases`. Multiple sites can belong to one scenario. The separate 23 family associations retain their original meaning.
4. Each ordinary scenario uses its own savepoint. The outer transaction aborts and the test compares the database fingerprint and catalog before and after. Audit log fixture IDs are explicit negative integers so no sequence advances outside rollback. Fixture uploads use local storage substitutes. No message delivery is tested.
5. The six refusal scenarios cover private creation on a public-only path, private stage-note carryover, direct writes to the termination link, a foreign employee, protected employee history, and global cleanup with protected history. The separate positive cleanup case uses only a new schema-only database. Every public table must be empty before seeding and after rollback. The test checks the surviving administrator, role and revocation record inside the transaction.

The rollback harness binds nested Prisma calls to a single connection and suppresses outbound mail and storage. It evaluates service behavior. It cannot establish real delivery, object persistence, independent transaction commits, endpoint parity or every concurrent interleaving. The ordinary integration tests and scoped AO writer tests cover those boundaries separately where supported. In particular, a synthetic service test of automatic membership creation or database cleanup grants no such capability to the R2 HTTP application.

## Startup and the 228 differences

The standalone entry and Docker still use the conventional read-only schema readiness gate. The npm production command targets that same compiled file. The negative control requires the unmapped entry to refuse the synthetic AO schema with all 228 differences. An ordinary process cannot opt into the mapped entry through a flag, environment variable or URL.

Loading the main module always starts the server, including under the REV-07 routing probe. The independent child imports the same module under a process-local rehearsal context with two generated clients, an IPC channel, no inherited database credentials, an ephemeral port and a loopback-only target. The child verifies both input and generated schema digests. Admission requires the existing exact catalog, extension checksums, migration histories, writer generation and read-only query pool. The programmatic startup validates each remaining key against `backend/prisma/release/ao/r2-operations.json`. Its digest, key set and proof digest are checked independently. A changed map or unreviewed key stops startup.

| Disposition | Count | Verification |
| --- | ---: | --- |
| Native definitions | 128 | Original catalog definitions and native client |
| Application references | 57 | 40 parent checks and 17 reference checks in the relationship inventory |
| Separate migration history | 14 | Development-only names absent from the 13 historical entries |
| Side tables | 14 | 13 storage mappings and the vehicle notification table |
| Preserved index set | 9 | No incompatible replacement, retained uniqueness where required |
| Relationship restrictions | 4 | Both update and delete restricted |
| Note semantics | 2 | Exactly one note source and nullable legacy source |
| Total | 228 | Compare the per-key proofs with the independent gate |

The mapped child serves authenticated reads on loopback. The gate checks the writer before, during and after a synthetic epoch permits a manager assignment. Restore and cleanup requests must remain unavailable. See `application.mappedStartup` and `application.fullApplication` for the two distinct outcomes.

## Reproduction

Use a disposable checkout with Node 22, locked dependencies, an installed Playwright Chromium and PostgreSQL 16 or 18. Do not set customer connection strings or supply a customer dump. Run the existing backend build and `bash backend/scripts/ci/release-gate.sh additive-compat` from the root. The gate creates its own databases and tears them down. Repeat in an independent checkout with the other PostgreSQL major. Read `application.services` together with `application.writeMatrix`, `coverage`, `application.r2` and the recovery evidence. A successful lab run does not authorize a rollout.
