# AO-1 startup in the distribution

This supersedes the startup limitations in 116 and 118 for a qualified AO-1 catalog. Merging source does not prepare a database. Keep production rollout on hold until the actual target, revision, operational permissions and service coverage have been reviewed separately. Never use the development migration sequence or import an isolated fixture into an existing installation.

## How it works

* The ordinary build generates two clients under dist/ao-clients. The physical writer uses application.prisma. The read-only projection combines physical scalar definitions with the named R2 relations. It is used only for queries. No Prisma diff is applied.
* The container and npm start the same dist/src/main.js. Authentication configuration and the original read-only readiness check run before binding a port. Without the AO control tables, the original readiness requirements stay in force. A control table selects strict AO admission and disallows fallback.
* The initial comparison must contain the exact reviewed set of 228 keys. Verify the full catalog, both histories, extension SQL, both generated schema hashes and the one-to-one operation proofs. An unexpected key, missing object or changed digest stops startup. The conventional migration comparison remains an independent diagnostic.
* The process computes a SHA-256 revision from the compiled application, generated clients and dependency lock. The latest epoch must already approve this revision and manifest. The NEW build kind identifies the forward application, as opposed to the protected CRB. It does not turn on a workflow engine. Startup never inserts an approval or changes write controls. The one-instance advisory lease remains mandatory.
* Remote AO connections require verified TLS and the exact reviewed PostgreSQL 16 or 18 catalog fingerprint, including ownership, ACLs and extensions. An unprepared target or a provider-specific catalog difference fails closed. Do not change owners or privileges to match a synthetic fixture. A separate target assessment is required. No live compatibility is inferred.
* After authentication, the AO server identifies its company tools in the session response. The ordinary SPA checks this capability and the role. Server permissions still govern every action. An ordinary installation without AO receives no capability.

## Scope and tests

The approved AO composition remains restricted. Its general-purpose pool is read-only. Only individually authorized handlers use the fenced writer under an approved epoch with writes enabled. Unqualified mutations, backup and restore commands, and the nine scheduler or worker initializers remain unavailable. The service tests in 118 do not grant extra HTTP permissions. Evaluate these limits before considering any cutover. Do not deploy this composition as a general-purpose replacement for unrestricted workflows.

Run the backend build and the additive-compat release gate against each disposable PostgreSQL major. The test starts a real child with the same command as the container and no client injection. It requires refusal with a missing or wrong approval, then supplies a separate synthetic epoch on the throwaway database only. It exercises CORS preflight, authentication, reads, protected routes, tenant and permission denials, a committed update and write closure. Compare the process proof digest with the independent per-key coverage report. The original programmatic rehearsal and protected rollback remain separate tests.
