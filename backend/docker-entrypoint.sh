#!/bin/sh
# Container start sequence (Phase 7A, L-1).
#
# The container NEVER changes the database schema. Migrations are a separate,
# explicit release step (scripts/release/release-migrate.mjs, run by an
# operator under an approved procedure — docs 69 / 74 / 75), not a side effect
# of starting a process. On start the server runs a READ-ONLY schema readiness
# check (src/schema/schema-readiness.ts) and refuses to start — exit code 1,
# the previous deployment keeps serving — when the database is not exactly at
# the schema this release expects (history, tables, columns, constraints,
# partial indexes, enums). There is no flag that skips that check, and
# `prisma migrate deploy` is not run here (it is not a supported path: doc 69).
# Any number of instances may start at the same time: the check only reads.
set -eu
cd /app
# An explicit command (docker run <image> <cmd…>, a console/one-off job) runs
# as-is, e.g. `node scripts/ops/tls-check.mjs` or `bash scripts/dr/snapshot.sh list`.
# With no command (App Platform service: no run_command) the server starts.
if [ "$#" -gt 0 ]; then exec "$@"; fi
echo "[entrypoint] $(node --version); $(pg_dump --version)"
echo "[entrypoint] starting dist/src/main.js (read-only schema readiness check first; no migrations)"
exec node dist/src/main.js
