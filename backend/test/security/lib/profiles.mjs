// Phase 7A-RBAC Package E (E1) — the two authorization fixture profiles and
// the test files each one executes. Not generated: review every change.
//
//   A  explicit-grant fixture (catalog defaults + the documented
//      FIXTURE_EXPLICIT_GRANTS of fixture/seed-security.mjs). The complete
//      regression suite runs on it, except the Profile-B-only files.
//   B  genuine default-role fixture: the fresh-installation defaults of the
//      final catalog and nothing else on any built-in role (verified by name
//      and by hash at fixture build). Runs the default-role acceptance suite
//      plus the existing files that need no explicit grant. A test that needs
//      an explicit-only permission first proves the refusal on the defaults,
//      then introduces the grant itself, in a separately identified test, and
//      removes it again.
export const PROFILES = Object.freeze(['A', 'B']);

/** Files that only make sense on the genuine default-role fixture. */
export const PROFILE_B_ONLY = Object.freeze([
  '70-phase7a-rbac-default-roles.test.mjs',
]);

/** Existing files that need no explicit grant and therefore also run on Profile B. */
export const PROFILE_B_SHARED = Object.freeze([
  '00-safety-guard.test.mjs',
  '65-phase7a-rbac-own-account.test.mjs',
  '66-phase7a-rbac-members.test.mjs',
  '67-phase7a-rbac-user-creation.test.mjs',
  '69-phase7a-rbac-final-matrix.test.mjs',
  '71-phase7a-rbac-rev082-last-admin.test.mjs',
  '72-pd-rev082-01-global-admin.test.mjs',
]);

export function parseProfile(argv) {
  const a = argv.find((x) => x.startsWith('--profile='));
  const p = a ? a.slice('--profile='.length) : 'A';
  if (!PROFILES.includes(p)) throw new Error(`unknown --profile=${p} (A or B)`);
  return p;
}

/** The manifest entries a profile executes (and reconciles). */
export function manifestForProfile(manifest, profile) {
  if (profile === 'B') return manifest.filter((m) => PROFILE_B_ONLY.includes(m.file) || PROFILE_B_SHARED.includes(m.file));
  return manifest.filter((m) => !PROFILE_B_ONLY.includes(m.file));
}
