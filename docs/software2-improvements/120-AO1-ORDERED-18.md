# AO-1 | Additional PostgreSQL 18 layout

Scope is limited to the order of existing columns. The source baseline is 106b42914a63cf303ff81aad3268f32e94822c64. No historical migration, Prisma schema, writer, access rule, report engine, trigger or owner changed.

## Admission and safety

- The original PG16 and PG18 profiles retain their previous fingerprints and manifest. A second PG18 profile describes one observed column order on the synthetic baseline. The application accepts this additional catalog only by its exact complete SHA-256 digest. It never rewrites a catalog before comparing it or learns an approval from a database.
- The additional profile has its own pre-addition digest, post-003 digest and post-004 digest. Statement-level fingerprints for the first three files live in the isolated gate. Extension evidence must refer to the base digest for the selected profile. Startup and each writer lease require the correct manifest for that profile and the existing build, epoch and write controls. The old manifest cannot authorize this new layout.
- The numeric permutation in backend/test/ao/ordered-18.json describes 24 tables and 440 moved ordinal positions. Each position points to a 1-based field in the reference table. The fixture changes only CREATE TABLE definitions in a fresh synthetic dump. Named COPY columns preserve data. The lab verifies every catalog key against the reference with just those positions permuted. It does not accept a dump path or any external database.
- A logical export omits physical gaps, owners and grants. The tests cannot establish the live digest. An unrecognized catalog, including provider-specific ownership or ACLs, still stops admission. Preserve those properties. Authorize another reviewed profile only after separate verification. No unqualified write path is opened.

## Reproduce in a disposable checkout

Use the prerequisites in backend/test/ao/README.md, full Git history, Node 22, pinned dependencies, PostgreSQL server binaries, Playwright and Chromium. Run from the repository root with no external database settings.

1. Run bash backend/scripts/ci/release-gate.sh backend-build.
2. Run bash backend/scripts/ci/release-gate.sh additive-compat on each of PostgreSQL 16 and 18.
3. With PostgreSQL 18 selected, also run bash backend/scripts/ci/release-gate.sh additive-ordered-18. This is a separate, required check for the new layout. The command fails on a different major.
4. Keep the remaining release checks, both permission profiles, browser acceptance and secure backup drill. Results from the conventional fixture do not expand AO permissions.

## Bundle and decision

The reviewed SQL inputs under backend/prisma/release/ao are 001-structures.sql, 002-columns.sql, 003-concurrent.sql and extensions/004-customer.sql. These are unchanged inputs to the gate. They are not a standalone production migration. Concurrent indexes need separate handling. Executing raw files would omit evidence, history, approval and restart safeguards. Never stamp the synthetic history onto a real database or run the development migrations to obtain a match.

The optional backend/scripts/ao/inspect-layout.sql is for a separate authorized operator using an existing restricted reader with verified TLS before any additions. Its only result is aggregate metadata. For the new layout expect 88 original tables, 1118 visible columns, ordered_diff zero, reference_diff 24, and no missing or extra tables. A nonzero dropped_slots, owner_differences, explicit_acls, default_acl_entries or additional_extensions requires investigation. A zero result is only an initial comparison. Check the complete catalog, permissions, both histories, image revision and supported operations separately. No user data or credentials should be provided.

Recovery uses the protected synthetic CRB process with the legacy client and current isolation controls. Close writes, drain the candidate, verify both backup formats and the protected artifact, exercise the restricted process, then resume the candidate in the lab. Preserve additive objects and rows. Never deploy the synthetic CRB or use destructive down migrations. The operational restrictions in 119 continue to apply. Production action requires separate approval.
