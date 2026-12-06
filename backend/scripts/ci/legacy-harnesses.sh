#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Phase 7A (E6, gate step 10) — the 22 legacy SaaS equivalence / isolation
# harnesses, reproducibly, on a DISPOSABLE local PostgreSQL cluster.
#
#   bash backend/scripts/ci/legacy-harnesses.sh [--evidence=<dir>] [--schema-only] [harness ...]
#
# --schema-only (gate step 11, migration validation): steps 1–2, then the
# read-only `release-migrate verify` and `status`, a second install refused on
# the now non-empty database, and stop.
#
# 1. initdb a throw-away cluster under a temp directory (loopback only, a
#    random free port; as root the server runs as the `postgres` OS user);
# 2. create tw_local_legacy and install the schema through the ONLY supported
#    path — scripts/release/release-migrate.mjs install (checked-out commit);
# 3. canonical seed (prisma/seed.ts) + synthetic dummy seed, kept as a
#    template database;
# 4. every harness runs on a fresh copy of the template (bounded: 15 min
#    each); its exit status AND its own "N/N PASS" line are both required;
# 5. reports/ files the harnesses write are restored (never committed); the
#    cluster and the temp directory are removed on exit, failure or signal.
#
# Synthetic data only; no network, no e-mail, no production access.
# Exit 0 only when every harness exited 0 and printed a complete pass line.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail
BACKEND=$(cd "$(dirname "$0")/../.." && pwd)
EVIDENCE="$BACKEND/test/security/.work/evidence/legacy-harnesses"
HARNESSES=()
SCHEMA_ONLY=0
for a in "$@"; do
  case "$a" in
    --evidence=*) EVIDENCE="${a#--evidence=}" ;;
    --schema-only) SCHEMA_ONLY=1 ;;
    *) HARNESSES+=("$a") ;;
  esac
done
if [ ${#HARNESSES[@]} -eq 0 ]; then
  HARNESSES=(
    saas:phase2-workflow-equivalence saas:phase2-workflow-isolation
    saas:phase2-workflow-mutation-equivalence saas:phase2-workflow-mutation-isolation
    saas:phase261-pipeline-equivalence saas:phase261-pipeline-isolation
    saas:phase262-pipeline-mutation-isolation saas:phase263-workflow-config-isolation
    saas:phase247-attendance-equivalence saas:phase247-attendance-isolation
    saas:phase248-attendance-mutation-isolation saas:phase249-attendance-lock-period-isolation
    saas:phase252-audit-log-read-equivalence saas:phase252-audit-log-read-isolation
    saas:phase256-audit-log-rbac-tenant-binding saas:phase258-audit-log-export-csv
    saas:phase257-audit-log-http-endpoints saas:phase259-audit-log-http-rate-limit
    saas:phase260-audit-log-http-rate-limit-envelope
    saas:phase2-notifications-equivalence saas:phase2-notifications-isolation
    saas:phase230-audit-log-harness
  )
fi

PGBIN=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}
[ -x "$PGBIN/initdb" ] || { echo "PostgreSQL server binaries not found (set PGBIN)"; exit 2; }
WORK=$(mktemp -d "${TMPDIR:-/tmp}/tw-legacy-XXXXXX")
chmod 755 "$WORK"
PORT=$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
AS=()
if [ "$(id -u)" = 0 ]; then AS=(runuser -u postgres --); chown postgres "$WORK"; fi
mkdir -p "$EVIDENCE"
SUMMARY="$EVIDENCE/summary.txt"; : > "$SUMMARY"

cleanup() {
  "${AS[@]}" "$PGBIN/pg_ctl" -D "$WORK/pg" -m immediate stop >/dev/null 2>&1 || true
  git -C "$BACKEND" checkout -- reports >/dev/null 2>&1 || true
  git -C "$BACKEND" clean -fdq -- reports >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'echo "interrupted"; exit 130' INT TERM HUP

step() { echo "== $*"; }
die() { echo "FAILED: $*" | tee -a "$SUMMARY"; exit 1; }

step "disposable cluster on 127.0.0.1:$PORT"
"${AS[@]}" "$PGBIN/initdb" -D "$WORK/pg" -U postgres -A trust -E UTF8 --no-locale --no-instructions >"$EVIDENCE/initdb.log" 2>&1 || die "initdb"
"${AS[@]}" "$PGBIN/pg_ctl" -D "$WORK/pg" -l "$WORK/pg.log" -w -t 60 \
  -o "-c listen_addresses=127.0.0.1 -c port=$PORT -c unix_socket_directories=$WORK -c fsync=off" start >/dev/null || die "pg_ctl start"
PSQL=("$PGBIN/psql" -h 127.0.0.1 -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -qAt)
"${PSQL[@]}" -c "CREATE DATABASE tw_local_legacy" || die "createdb"

export NODE_ENV=development
export DATABASE_URL="postgresql://postgres@127.0.0.1:$PORT/tw_local_legacy"
cd "$BACKEND" || exit 2
step "schema: release-migrate install (supported path)"
SHA=$(git -C "$BACKEND" rev-parse HEAD)
timeout 900 node scripts/release/release-migrate.mjs install --db="$DATABASE_URL" --local-only --release-sha="$SHA" \
  --evidence="$EVIDENCE/release-install.json" >"$EVIDENCE/release-install.log" 2>&1 || die "release-migrate install (see release-install.log)"
if [ $SCHEMA_ONLY = 1 ]; then
  step "release-migrate verify / status (read-only)"
  timeout 600 node scripts/release/release-migrate.mjs verify --db="$DATABASE_URL" --local-only --release-sha="$SHA" \
    --evidence="$EVIDENCE/release-verify.json" >"$EVIDENCE/release-verify.log" 2>&1 || die "release-migrate verify (see release-verify.log)"
  timeout 600 node scripts/release/release-migrate.mjs status --db="$DATABASE_URL" --local-only --release-sha="$SHA" \
    --evidence="$EVIDENCE/release-status.json" >"$EVIDENCE/release-status.log" 2>&1 || die "release-migrate status"
  step "a second install on the installed database must be refused"
  if timeout 600 node scripts/release/release-migrate.mjs install --db="$DATABASE_URL" --local-only --release-sha="$SHA" \
      --evidence="$EVIDENCE/release-reinstall-refused.json" >"$EVIDENCE/release-reinstall-refused.log" 2>&1; then
    die "install on a non-empty database was NOT refused"
  fi
  echo "PASS | migrations | install + verify + status; re-install refused" | tee -a "$SUMMARY"
  exit 0
fi
step "canonical + synthetic seed"
timeout 900 npm run -s seed >"$EVIDENCE/seed.log" 2>&1 || die "seed"
timeout 900 npm run -s seed:dummy >"$EVIDENCE/seed-dummy.log" 2>&1 || die "seed:dummy"
"${PSQL[@]}" -d postgres -c "CREATE DATABASE tw_local_legacy_template TEMPLATE tw_local_legacy" || die "template"

FAIL=0
for h in "${HARNESSES[@]}"; do
  "${PSQL[@]}" -d postgres -c "DROP DATABASE IF EXISTS tw_local_legacy WITH (FORCE)" -c "CREATE DATABASE tw_local_legacy TEMPLATE tw_local_legacy_template" || die "reset for $h"
  log="$EVIDENCE/${h//:/_}.log"
  timeout -k 30 900 npm run -s "$h" >"$log" 2>&1
  rc=$?
  # The harness's own verdict: "N/N PASS" / "N/N cases PASS" with N == N.
  line=$(grep -E "[0-9]+/[0-9]+ (cases )?PASS" "$log" | tail -1)
  complete=0
  if [[ "$line" =~ ([0-9]+)/([0-9]+)\ (cases\ )?PASS ]] && [ "${BASH_REMATCH[1]}" = "${BASH_REMATCH[2]}" ] && [ "${BASH_REMATCH[2]}" -gt 0 ]; then complete=1; fi
  verdict=PASS
  if [ $rc -ne 0 ] || [ $complete -ne 1 ]; then verdict=FAIL; FAIL=$((FAIL + 1)); fi
  echo "$verdict | $h | exit=$rc | ${line:-<no pass line>}" | tee -a "$SUMMARY"
  # Keep the harness's own per-case report (reports/ is restored below).
  mkdir -p "$EVIDENCE/reports/${h//:/_}"
  git -C "$BACKEND" status --porcelain -uall -- reports | sed 's/^...//' | while read -r f; do
    [ -f "$BACKEND/../$f" ] && cp "$BACKEND/../$f" "$EVIDENCE/reports/${h//:/_}/" 2>/dev/null
    [ -f "$BACKEND/$f" ] && cp "$BACKEND/$f" "$EVIDENCE/reports/${h//:/_}/" 2>/dev/null
  done
  git -C "$BACKEND" checkout -- reports >/dev/null 2>&1 || true
  git -C "$BACKEND" clean -fdq -- reports >/dev/null 2>&1 || true
done
echo "legacy harnesses: $(( ${#HARNESSES[@]} - FAIL ))/${#HARNESSES[@]} passed" | tee -a "$SUMMARY"
[ $FAIL -eq 0 ]
