#!/usr/bin/env bash
# TempWorks Phase 7B — read-only assessment launcher (Linux / macOS / WSL / Git Bash).
# Same steps and rules as phase7b.ps1 (README.md). Run from the operator's own
# authorized computer, never from CI.
#
#   ./phase7b.sh check     --out=DIR
#   ./phase7b.sh identify  --target=FILE --out=DIR [--use-pgpass]
#   ./phase7b.sh assess-db --target=FILE --out=DIR [--use-pgpass] [--only=Q-02,Q-04]
#   ./phase7b.sh provider  --out=DIR [--bucket=NAME] [--synthetic]
#   ./phase7b.sh storage   --storage=FILE --out=DIR
#   ./phase7b.sh bundle    --out=DIR [--input=FILE]
#   ./phase7b.sh validate  --out=DIR [--probe-password]
#
# Secrets are read with `read -s` (no echo), passed to the ONE node process
# that needs them through its environment (never argv), and unset afterwards.
# Shell tracing (set -x) is refused.
set -euo pipefail
case $- in *x*) echo "REFUSED: shell tracing (set -x) would print secrets"; exit 3 ;; esac
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../../.." && pwd)"
fail() { echo "REFUSED: $*" >&2; exit 3; }

step="${1:-}"; shift || true
TARGET=""; OUT=""; STORAGE=""; INPUT=""; BUCKET=""; ONLY=""; PGPASS=0; SYNTH=0; PROBE=0
for a in "$@"; do
  case "$a" in
    --target=*) TARGET="${a#*=}" ;; --out=*) OUT="${a#*=}" ;; --storage=*) STORAGE="${a#*=}" ;;
    --input=*) INPUT="${a#*=}" ;; --bucket=*) BUCKET="${a#*=}" ;; --only=*) ONLY="${a#*=}" ;;
    --use-pgpass) PGPASS=1 ;; --synthetic) SYNTH=1 ;; --probe-password) PROBE=1 ;;
    *) fail "unknown argument (credentials are never accepted as arguments): ${a%%=*}" ;;
  esac
done
[ -n "$OUT" ] || fail "--out=<evidence folder outside the repository> is required"

command -v node >/dev/null || fail "Node.js 20 or newer is required"
major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 20 ] || fail "Node.js $major found; 20 or newer is required"
for m in pg typescript @aws-sdk/client-s3; do
  [ -f "$REPO/backend/node_modules/$m/package.json" ] || fail "backend dependency '$m' missing: run 'npm ci' in backend/ first"
done
# Refuse an evidence folder inside the checkout BEFORE creating anything (assess-db re-checks with real paths).
OUT="$(node -e 'console.log(require("path").resolve(process.argv[1]))' "$OUT")"
case "$OUT/" in "$REPO/"*|"$(cd "$REPO" && pwd -P)/"*) fail "the evidence folder must be OUTSIDE the repository checkout" ;; esac
mkdir -p "$OUT"; chmod 700 "$OUT" 2>/dev/null || true
OUT="$(cd "$OUT" && pwd -P)"
for v in PGPASSWORD DATABASE_URL PHASE7B_PGPASSWORD; do
  if [ -n "${!v:-}" ]; then echo "note: $v is set in this shell; the toolkit ignores it (consider: unset $v)"; fi
done
unset PHASE7B_PGPASSWORD PHASE7B_CONFIRM_FINGERPRINT PHASE7B_S3_ACCESS_KEY_ID PHASE7B_S3_SECRET_ACCESS_KEY

cd "$HERE"
PW=""
read_pw() {
  [ "$PGPASS" = 1 ] && return 0
  read -r -s -p "Password of the READ-ONLY database role (hidden): " PW; echo
  [ -n "$PW" ] || fail "empty password"
}
cleanup() { PW=""; unset PW; }
trap cleanup EXIT

case "$step" in
  check) echo "OK: node $(node -v); dependencies present; evidence folder outside the repository: $OUT" ;;
  identify)
    [ -n "$TARGET" ] || fail "--target is required"; read_pw
    PHASE7B_PGPASSWORD="$PW" node assess-db.mjs identify --target="$TARGET" --out="$OUT" ;;
  assess-db)
    [ -n "$TARGET" ] || fail "--target is required"; read_pw
    PHASE7B_PGPASSWORD="$PW" node assess-db.mjs identify --target="$TARGET" --out="$OUT"
    echo; echo "Compare the database, user and fingerprint above with the target you were authorized to assess."
    read -r -p "Type the fingerprint to confirm (anything else stops here): " FP
    [[ "$FP" =~ ^[0-9a-f]{16}$ ]] || fail "fingerprint not confirmed; nothing was assessed"
    set +e
    if [ -n "$ONLY" ]; then PHASE7B_PGPASSWORD="$PW" PHASE7B_CONFIRM_FINGERPRINT="$FP" node assess-db.mjs assess --target="$TARGET" --out="$OUT" --only="$ONLY"
    else PHASE7B_PGPASSWORD="$PW" PHASE7B_CONFIRM_FINGERPRINT="$FP" node assess-db.mjs assess --target="$TARGET" --out="$OUT"; fi
    rc=$?; set -e; exit $rc ;;
  provider)
    args=(--out="$OUT"); [ -n "$BUCKET" ] && args+=(--bucket="$BUCKET"); [ "$SYNTH" = 1 ] && args+=(--environment=synthetic)
    node assess-provider.mjs "${args[@]}" ;;
  storage)
    [ -n "$STORAGE" ] || fail "--storage is required"
    read -r -s -p "READ-ONLY storage access key id (hidden): " KID; echo
    read -r -s -p "READ-ONLY storage secret key (hidden): " KSEC; echo
    set +e; PHASE7B_S3_ACCESS_KEY_ID="$KID" PHASE7B_S3_SECRET_ACCESS_KEY="$KSEC" node assess-storage.mjs --storage="$STORAGE" --out="$OUT"; rc=$?; set -e
    KID=""; KSEC=""; exit $rc ;;
  bundle)
    if [ -n "$INPUT" ]; then node build-bundle.mjs --out="$OUT" --input="$INPUT"; else node build-bundle.mjs --out="$OUT"; fi ;;
  validate)
    if [ "$PROBE" = 1 ]; then
      read -r -s -p "Value that must not appear in the bundle, e.g. the database password (hidden): " PV; echo
      set +e; PHASE7B_PROBE_VALUE="$PV" node validate-bundle.mjs --bundle="$OUT/sanitized" --probe-env=PHASE7B_PROBE_VALUE; rc=$?; set -e
      PV=""; exit $rc
    fi
    node validate-bundle.mjs --bundle="$OUT/sanitized" ;;
  *) fail "step must be one of: check identify assess-db provider storage bundle validate" ;;
esac
