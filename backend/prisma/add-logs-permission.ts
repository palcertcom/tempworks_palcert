export {};
// Phase 7A-RBAC (D-07 / REV-078, approval 1.1) — RETIRED. This script used to
// grant logs:read to EVERY role that lacked it (including custom and agency roles),
// on whatever DATABASE_URL pointed to, outside any transaction and without
// history. It could silently reset or widen established grants, so it now
// REFUSES and changes nothing. Supported paths (doc 82):
//   * empty installation  → npm run seed            (P2 registration + P1 fresh install)
//   * new catalog role    → npm run seed            (P3: creates absent roles only)
//   * any existing role   → an approved change set, local-only:
//       node scripts/permissions/permission-admin.mjs apply --change-set=<file> --checksum=<sha256> --release-sha=<HEAD> --local-only
//   * report              → npm run db:sync-permissions (read-only)
console.error('REFUSED: add-logs-permission.ts is retired (Phase 7A-RBAC, D-07). It would change role grants outside the supported, audited paths. See docs/software2-improvements/82-SAFE-PERMISSION-MANAGEMENT-AND-CHANGESETS.md.');
process.exit(3);
