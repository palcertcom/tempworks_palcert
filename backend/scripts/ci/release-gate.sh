#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Phase 7A (E6) — the release gate, one step at a time or all in order.
# The GitHub Actions workflow .github/workflows/release-gate.yml calls exactly
# these steps; locally the same command is the equivalent of the CI run:
#
#   bash backend/scripts/ci/release-gate.sh all            # every step, in order
#   bash backend/scripts/ci/release-gate.sh <step> [...]   # selected steps
#
# Steps (each bounded by `timeout`; any failure stops the run with exit 1):
#    1 install           clean install (npm ci) — frontend and backend
#    2 backend-tsc       backend type check (prisma generate + tsc --noEmit)
#    3 backend-build     backend build (nest build)
#   3b additive-compat   AO-1 synthetic schema and data safety (no runtime activation)
#    4 frontend-tsc      frontend type check (tsc --noEmit, whole project)
#    5 frontend-build    frontend production build (vite)
#    6 static-checks     every check script in the root package.json
#    7 mutation-body     mutation-body guard (with the Phase 7A review rule)
#    8 selftests         runner / fixture / guard self-tests (pure set)
#    9 security-suite    the full HTTP security suite (fixture + server + manifest reconciliation),
#                        RBAC fixture Profile A (explicit-grant fixture)
#   9b security-suite-profile-b  Phase 7A-RBAC default-role acceptance: RBAC fixture
#                        Profile B (exactly the approved defaults, hash-verified) + the shared RBAC files
#   10 legacy-harnesses  the 22 legacy SaaS harnesses on a disposable cluster
#   11 migrations        release-migrate install / verify on a disposable cluster + canonical-check test
#                        + Phase 7A-RBAC safe permission management (A7 1–16, negative control)
#   12 browser           browser acceptance, phases 2 – 7A + 7A-RBAC default roles (Playwright, synthetic fixture; 7a-rbac on Profile B)
#   13 backup-restore    secure backup / restore drill (local S3 simulator)
#   14 private-storage   private-storage / confidential-locator checks
#   15 dependency-audit  npm audit vs the documented residuals
#   16 evidence          collect the evidence directory
#
# Nothing here deploys, contacts production, sends e-mail or moves money:
# databases are disposable local clusters, storage is a local simulator, the
# server runs behind the suite's egress guard.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail
BACKEND=$(cd "$(dirname "$0")/../.." && pwd)
ROOT=$(cd "$BACKEND/.." && pwd)
EVID=${GATE_EVIDENCE:-$ROOT/gate-evidence}
mkdir -p "$EVID"
export CI=${CI:-true}

run() { # run <minutes> <label> <command...>
  local min=$1 label=$2; shift 2
  echo "::group::$label"
  local t0=$SECONDS
  timeout -k 60 "$((min * 60))" "$@" 2>&1 | tee "$EVID/$label.log"
  local rc=${PIPESTATUS[0]}
  echo "::endgroup::"
  echo "$label exit=$rc seconds=$((SECONDS - t0))" | tee -a "$EVID/steps.txt"
  [ "$rc" -eq 0 ] || { echo "GATE STEP FAILED: $label (exit $rc)"; exit 1; }
}

static_checks() {
  cd "$ROOT" || return 2
  local fail=0
  # Every script of the root package.json except the build / dev / preview
  # commands and the i18n:check aggregate (its three parts run on their own).
  local n=0
  for s in $(node -e "const s=require('./package.json').scripts;console.log(Object.keys(s).filter(k=>!['build','dev','preview','i18n:check'].includes(k)).join(' '))"); do
    n=$((n + 1))
    # Log names without ':' (script names like `i18n:check-keys`): the CI
    # artifact upload refuses file names containing a colon.
    local log="static-${s//:/_}.log"
    if npm run -s "$s" >"$EVID/$log" 2>&1; then echo "PASS $s"; else echo "FAIL $s (see $log)"; fail=1; fi
  done
  if node scripts/api-error-localization-check.mjs >"$EVID/static-api-error-localization.log" 2>&1; then echo "PASS api-error-localization"; else echo "FAIL api-error-localization"; fail=1; fi
  echo "static checks run: $((n + 1))"
  [ "$n" -ge 26 ] || { echo "expected at least 26 package.json checks, found $n"; fail=1; }
  return $fail
}

migrations() {
  cd "$BACKEND" || return 2
  node --test --test-reporter=spec scripts/release/tests/check-canonical.test.mjs || return 1
  # doc 99: production schema reconciliation (synthetic drift fixture →
  # reconcile → the 14 release migrations → readiness; negative controls).
  # doc 100 X-12 correction: client-program environment (passwordless URL + PGPASSWORD, no prompt, redaction)
  # on a password-protected throwaway cluster.
  node --test --test-reporter=spec scripts/release/tests/pg-client-env.test.mjs || return 1
  R1_EVIDENCE="$EVID/reconciliation-r1.json" node --test --test-reporter=spec scripts/release/tests/reconciliation.test.mjs || return 1
  # Phase 7A-RBAC (D-07 / REV-078): safe permission management, A7 tests 1–16
  # + negative control, on a throwaway local cluster.
  node --test --test-concurrency=1 --test-reporter=spec scripts/permissions/tests/permission-safety.test.mjs || return 1
  # Phase 7B operator toolkit: synthetic verification only (throwaway local
  # cluster, synthetic data; never a provider or production credential).
  node --test --test-concurrency=1 --test-reporter=spec scripts/operations/phase7b-readonly/test/phase7b-toolkit.test.mjs || return 1
  bash scripts/ci/legacy-harnesses.sh --evidence="$EVID/migrations" --schema-only
}
# `timeout` executes programs, not shell functions: the function steps run as
# `timeout … bash -c <function>`, so the child shell needs them and the paths.
export BACKEND ROOT EVID
export -f static_checks migrations

step() {
  case "$1" in
    install)          run 20 01-install bash -c "cd '$ROOT' && npm ci --no-audit --no-fund && cd '$BACKEND' && npm ci --no-audit --no-fund" ;;
    backend-tsc)      run 10 02-backend-tsc bash -c "cd '$BACKEND' && npx prisma generate && npx tsc --noEmit -p tsconfig.json" ;;
    backend-build)    run 10 03-backend-build bash -c "cd '$BACKEND' && npm run build" ;;
    additive-compat) run 15 03b-additive-compat bash -c "cd '$BACKEND' && env -i PATH=\"\$PATH\" HOME=\"\$HOME\" NODE_PATH=\"\${NODE_PATH:-}\" PLAYWRIGHT_BROWSERS_PATH=\"\${PLAYWRIGHT_BROWSERS_PATH:-}\" TZ=UTC AO_BROWSER=1 node test/ao/check.mjs" ;;
    additive-ordered-18) run 15 03b-additive-ordered-18 bash -c "cd '$BACKEND' && env -i PATH=\"\$PATH\" HOME=\"\$HOME\" NODE_PATH=\"\${NODE_PATH:-}\" PLAYWRIGHT_BROWSERS_PATH=\"\${PLAYWRIGHT_BROWSERS_PATH:-}\" TZ=UTC AO_BROWSER=1 node test/ao/check.mjs --ordered-18" ;;
    # The frontend manifest has no TypeScript of its own: use the backend's
    # pinned compiler (never whatever major `npx` would download).
    frontend-tsc)     run 10 04-frontend-tsc bash -c "cd '$ROOT' && '$BACKEND/node_modules/.bin/tsc' --version && '$BACKEND/node_modules/.bin/tsc' --noEmit -p tsconfig.json" ;;
    frontend-build)   run 10 05-frontend-build bash -c "cd '$ROOT' && npm run build" ;;
    static-checks)    run 15 06-static-checks bash -c static_checks ;;
    mutation-body)    run 5 07-mutation-body bash -c "cd '$BACKEND' && node scripts/ci/mutation-body-guard.mjs" ;;
    selftests)        run 15 08-selftests bash -c "cd '$BACKEND' && env -i PATH=\"\$PATH\" HOME=\"\$HOME\" node test/security/run.mjs --selftests-only" ;;
    # Phase 7A-RBAC (E1, §8): both RBAC fixture profiles are required. Each
    # run's evidence is kept separately (the work directory is reused).
    security-suite)   run 60 09-security-suite bash -c "cd '$BACKEND' && env -i PATH=\"\$PATH\" HOME=\"\$HOME\" node test/security/run.mjs --profile=A; rc=\$?; rm -rf '$EVID/security-suite-profileA'; cp -r test/security/.work/evidence '$EVID/security-suite-profileA' 2>/dev/null; exit \$rc" ;;
    security-suite-profile-b) run 30 09b-security-suite-profile-b bash -c "cd '$BACKEND' && env -i PATH=\"\$PATH\" HOME=\"\$HOME\" node test/security/run.mjs --profile=B; rc=\$?; rm -rf '$EVID/security-suite-profileB'; cp -r test/security/.work/evidence '$EVID/security-suite-profileB' 2>/dev/null; exit \$rc" ;;
    legacy-harnesses) run 90 10-legacy-harnesses bash "$BACKEND/scripts/ci/legacy-harnesses.sh" --evidence="$EVID/legacy-harnesses" ;;
    migrations)       run 30 11-migrations bash -c migrations ;;
    # Every browser acceptance suite (phases 2 – 7A), each on its own fresh
    # fixture. Phase 2b also executes the three 2c cases.
    browser)          run 150 12-browser bash -c "cd '$BACKEND' && node test/browser/run-acceptance.mjs '$EVID/browser' --phases=2,2b,3,4,5,6,7a,7a-rbac" ;;
    backup-restore)   run 30 13-backup-restore bash -c "cd '$BACKEND' && node scripts/dr/tests/secure-restore-drill.mjs --out '$EVID/secure-restore-drill.json'" ;;
    private-storage)  run 15 14-private-storage bash -c "cd '$BACKEND' && node --test --test-reporter=spec test/security/selftest/confidential-locators.selftest.mjs && node scripts/ci/private-storage-check.mjs" ;;
    dependency-audit) run 10 15-dependency-audit bash -c "cd '$BACKEND' && node scripts/ci/dependency-audit.mjs --evidence='$EVID/dependency-audit'" ;;
    evidence)         run 5 16-evidence bash -c "cp -r '$BACKEND/test/security/.work/evidence' '$EVID/security-suite' 2>/dev/null; ls -R '$EVID' | head -200" ;;
    *) echo "unknown step: $1"; exit 2 ;;
  esac
}

ALL=(install backend-tsc backend-build additive-compat frontend-tsc frontend-build static-checks mutation-body selftests security-suite security-suite-profile-b legacy-harnesses migrations browser backup-restore private-storage dependency-audit evidence)
[ $# -gt 0 ] || { echo "usage: $0 all | <step> [...]   steps: ${ALL[*]}"; exit 2; }
if [ "$1" = all ]; then set -- "${ALL[@]}"; fi
for s in "$@"; do step "$s"; done
echo "release gate: all requested steps passed ($*)"
