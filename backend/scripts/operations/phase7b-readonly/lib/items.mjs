// Phase 7B operator toolkit — the checklist items 1 – 36 (docs 74 / 89) and
// the rules that turn collected, sanitized parts into an item status.
//
// Item status:  VERIFIED | FINDING | BLOCKED | NOT_APPLICABLE |
//               DEFERRED_BY_AUTHORIZATION | NOT_EXECUTED
// Basis:        OBSERVED (read from the database / provider export / storage
//               metadata by this toolkit) | MANUAL_ATTESTATION (operator
//               input file) | PROJECTION (computed future state; never makes
//               an item VERIFIED) | APPROXIMATION (a re-implemented rule whose
//               deployment is not confirmed; never VERIFIED) | NOT_OBSERVED.
//
// Meaning: VERIFIED = the observation was made completely and matches the
// expected state (for inventories: completely observed, nothing that needs a
// decision); FINDING = observed, and the state needs a decision or action
// before the release (it is never "fixed" by this toolkit); BLOCKED = not
// observed completely (absent object, timeout, permission, missing input).
// Merge rule for an item built from several parts: any FINDING → FINDING;
// else all VERIFIED → VERIFIED; else BLOCKED.
import { BASELINE_REVISION, RELEASE_REVISION } from './core.mjs';

export const ITEMS = [
  [1, 'Deployed application revision', 'provider export (active deployment commit) or operator attestation', 'provider'],
  [2, 'PostgreSQL version', 'Q-02', 'db'],
  [3, 'Actual schema catalog', 'Q-03 (catalog.mjs + application readiness check, read-only)', 'db'],
  [4, 'Migration history', 'Q-04', 'db'],
  [5, 'Failed / incomplete migrations', 'Q-04', 'db'],
  [6, 'Migration checksums', 'Q-04 vs release-manifest.json', 'db'],
  [7, 'Database role capabilities', 'Q-07 + preflight (effective privileges)', 'db'],
  [8, 'BD-02 authentication configuration', 'provider app-spec export (allowlisted names / values, secret presence only) + operator attestations C-01 – C-09', 'provider+manual'],
  [9, 'BD-44 throttling / proxy topology', 'operator attestations T-01 – T-04 + provider instance count', 'manual'],
  [10, 'Legacy tenantless accounts and agencies', 'Q-10 (legacy-unlinked-inventory queries)', 'db'],
  [11, 'Current role grants and revocations', 'Q-11 (P4 read-only reconciliation vs pre-RBAC defaults and final matrix)', 'db'],
  [12, 'Required finance:bulk-create grants', 'Q-12 holders + product-owner input', 'db+manual'],
  [13, 'Historical global payroll locks', 'Q-13', 'db'],
  [14, 'Historical tenant-stamp conflicts', 'Q-14 + Q-13 attribution', 'db'],
  [15, 'Historical contract termination links', 'Q-15', 'db'],
  [16, 'Historical workflow notes', 'Q-16', 'db'],
  [17, 'Document-type reconciliation', 'Q-17', 'db'],
  [18, 'Pending legacy digest deferrals', 'Q-18', 'db'],
  [19, 'Confidential object classification', 'storage metadata listing classified by storage-asset-policy (counts per class × ACL)', 'storage'],
  [20, 'Provider bucket policy', 'storage metadata (bucket policy / ACL / CORS summary)', 'storage'],
  [21, 'CDN configuration', 'provider export (CDN endpoints) + operator attestation', 'provider+manual'],
  [22, 'Backup availability (metadata only)', 'Q-22 + provider backup list (metadata); restore DEFERRED_BY_AUTHORIZATION', 'db+provider'],
  [23, 'Real current role grants', 'Q-11 (final matrix comparison, fingerprints)', 'db'],
  [24, 'Existing custom grants', 'Q-11 extra grants (vs pre-RBAC defaults)', 'db'],
  [25, 'Existing revocations', 'Q-11 missing defaults (vs pre-RBAC defaults)', 'db'],
  [26, 'Unknown historical grant intent', 'items 24 / 25 + business-owner decisions (operator input)', 'db+manual'],
  [27, 'Membership and agency overrides', 'Q-27', 'db'],
  [28, 'Tenantless accounts', 'Q-10 (= item 10)', 'db'],
  [29, 'Active administrators per tenant', 'Q-29 (current semantics + projections)', 'db+provider'],
  [30, 'Explicit finance:bulk-create grants', 'Q-12 + product-owner input', 'db+manual'],
  [31, 'Explicit attendance:lock grants', 'Q-12 + product-owner input', 'db+manual'],
  [32, 'Restore / membership-management grants', 'Q-12 + product-owner input', 'db+manual'],
  [33, 'Proposed production change sets', 'written by the reviewer from items 23 – 32 (documents only)', 'review'],
  [34, 'D-07 migration status', 'Q-04', 'db'],
  [35, 'Actual production migration history', 'Q-04 (items 4 – 6) vs the 27-entry manifest', 'db'],
  [36, 'Authorization compatibility before / after cutover (restored copy)', 'not executed', 'deferred'],
].map(([n, title, method, source]) => ({ n, id: `7b-${String(n).padStart(2, '0')}`, title, method, source }));

export const STATUSES = ['VERIFIED', 'FINDING', 'BLOCKED', 'NOT_APPLICABLE', 'DEFERRED_BY_AUTHORIZATION', 'NOT_EXECUTED'];
export const BASES = ['OBSERVED', 'MANUAL_ATTESTATION', 'PROJECTION', 'APPROXIMATION', 'NOT_OBSERVED'];

/** Merge several part statuses: any FINDING → FINDING; all VERIFIED → VERIFIED; else BLOCKED. */
export function merge(statuses) {
  if (statuses.includes('FINDING')) return 'FINDING';
  if (statuses.length && statuses.every((s) => s === 'VERIFIED')) return 'VERIFIED';
  return 'BLOCKED';
}

const blocked = (reason, extra = {}) => ({ status: 'BLOCKED', basis: ['NOT_OBSERVED'], reasons: [reason], ...extra });
const sum = (o) => Object.values(o ?? {}).reduce((s, v) => s + (typeof v === 'number' ? v : 0), 0);

/**
 * Evaluate every item from the collected parts.
 * parts = { db: { preflight, identity, queries: {Q-xx: {status, out}} } | null,
 *           provider: {...} | null, storage: {...} | null, input: operator input | null }
 */
export function evaluate(parts) {
  const db = parts.db; const pv = parts.provider; const st = parts.storage; const inp = parts.input ?? {};
  const q = (id) => db?.queries?.[id] ?? null;
  const dbReason = (id) => {
    if (!db) return 'database part not collected (assess-db not run or refused)';
    const r = q(id); if (!r) return `${id} not executed`;
    return `${id} ${r.status}${r.out?.missing ? ` (absent: ${r.out.missing.join(', ')})` : ''}`;
  };
  const ok = (id) => q(id) && q(id).status === 'OK';
  const res = {};
  const set = (n, r) => { res[n] = { manualInputRequired: [], facts: {}, reasons: [], ...r }; };

  // 1 — deployed revision
  {
    const obs = pv?.app?.activeDeployment?.commit ?? null;
    const att = inp.deployedRevision?.sha ?? null;
    const rev = obs ?? att;
    if (!rev) set(1, blocked('no provider deployment export and no operator attestation', { manualInputRequired: ['deployedRevision.sha (operator-input.json) or the provider app export'] }));
    else {
      const known = rev.startsWith(BASELINE_REVISION.slice(0, 12)) || BASELINE_REVISION.startsWith(rev) ? 'BASELINE' : rev.startsWith(RELEASE_REVISION.slice(0, 12)) || RELEASE_REVISION.startsWith(rev) ? 'RELEASE' : 'UNKNOWN';
      const mismatch = obs && att && !(obs.startsWith(att) || att.startsWith(obs));
      set(1, { status: mismatch ? 'FINDING' : known === 'BASELINE' ? 'VERIFIED' : 'FINDING', basis: [obs ? 'OBSERVED' : 'MANUAL_ATTESTATION'],
        facts: { revision: rev.slice(0, 40), matches: known, observedAndAttestedDisagree: !!mismatch },
        reasons: known === 'BASELINE' ? ['production runs the original-import baseline revision (the expected pre-release state)'] : known === 'RELEASE' ? ['production already runs the release revision: the release was deployed outside this record'] : ['deployed revision is neither the baseline nor the reviewed release revision'] });
    }
  }
  // 2 — PostgreSQL version
  if (!ok('Q-02')) set(2, blocked(dbReason('Q-02')));
  else { const m = q('Q-02').out.major; set(2, { status: m >= 13 && m <= 18 ? 'VERIFIED' : 'FINDING', basis: ['OBSERVED'], facts: q('Q-02').out, reasons: [m >= 13 && m <= 18 ? `major ${m} within 13 – 18` : `major ${m} outside the supported range`] }); }
  // 3 — catalog
  if (!q('Q-03') || !q('Q-03').out?.catalogSha256) set(3, blocked(dbReason('Q-03')));
  else { const o = q('Q-03').out; set(3, { status: o.matchesBaseline ? 'VERIFIED' : 'FINDING', basis: ['OBSERVED'], facts: o, reasons: [o.matchesBaseline ? 'catalog equals the original-import baseline' : `${o.baselineDifferences} difference(s) from the original-import baseline`] }); }
  // 4 – 6, 34, 35 — migration history
  if (!ok('Q-04')) { for (const n of [4, 5, 6, 35]) set(n, blocked(dbReason('Q-04'))); const d = q('Q-04')?.out?.d07TablePresent; set(34, d === undefined || d === null ? blocked(dbReason('Q-04')) : { status: d ? 'FINDING' : 'BLOCKED', basis: ['OBSERVED'], facts: { d07TablePresent: d }, reasons: ['history table unreadable'] }); }
  else {
    const o = q('Q-04').out;
    const hMissing = o.historical.filter((h) => !h.finished).map((h) => h.ref);
    const rPresent = o.release.filter((r) => r.present).map((r) => r.ref);
    const failed = o.unresolvedFailed.length + o.historical.reduce((s, h) => s + h.failedAttempts, 0) - o.historical.filter((h) => h.failedAttempts && h.finished).reduce((s, h) => s + h.failedAttempts, 0);
    const mism = [...o.historical, ...o.release].filter((h) => h.checksumMatch === false).map((h) => h.ref);
    set(4, { status: !hMissing.length && !o.unknownMigrations.length && !rPresent.length ? 'VERIFIED' : 'FINDING', basis: ['OBSERVED'], facts: { rows: o.rows, historicalNotFinished: hMissing, unknownMigrations: o.unknownMigrations.length, releasePresent: rPresent }, reasons: hMissing.length ? ['historical migrations missing or unfinished'] : o.unknownMigrations.length ? ['unknown migration names (out-of-band changes)'] : rPresent.length ? ['release migrations already present (partial earlier deployment)'] : ['H1 – H13 finished; no unknown or release entries'] });
    set(5, { status: o.unresolvedFailed.length === 0 ? 'VERIFIED' : 'FINDING', basis: ['OBSERVED'], facts: { unresolvedFailed: o.unresolvedFailed.length, failedAttemptsResolvedLater: Math.max(0, failed) }, reasons: [o.unresolvedFailed.length ? 'failed / incomplete migration without a later successful row' : 'no unresolved failed migration'] });
    set(6, o.historical.some((h) => h.checksumMatch !== null) ? { status: mism.length ? 'FINDING' : 'VERIFIED', basis: ['OBSERVED'], facts: { checksumMismatches: mism }, reasons: [mism.length ? 'applied checksum differs from the repository' : 'every applied manifest migration has the approved checksum'] } : blocked('no finished historical migration to compare'));
    const r14 = o.release.find((r) => r.ref === 'R14');
    set(34, { status: !o.d07TablePresent && !r14.present ? 'VERIFIED' : 'FINDING', basis: ['OBSERVED'], facts: { d07TablePresent: o.d07TablePresent, r14Present: r14.present }, reasons: [!o.d07TablePresent && !r14.present ? 'D-07 history absent, as expected before the upgrade' : o.d07TablePresent && !r14.present ? 'role_permission_changes present without R14 (out-of-band DDL)' : 'R14 already applied'] });
    set(35, { status: merge([res[4].status, res[5].status, res[6].status]), basis: ['OBSERVED'], facts: { historicalFinished: 13 - hMissing.length, releasePresent: rPresent.length, ofManifest: o.historical.length + o.release.length }, reasons: ['= items 4 – 6 against the 27-entry manifest'] });
  }
  // 7 — role capabilities
  if (!ok('Q-07')) set(7, blocked(dbReason('Q-07')));
  else {
    const o = q('Q-07').out;
    const elevated = o.roles.filter((r) => r.superuser || r.createRole || r.createDb || r.replication || r.bypassRls || r.elevatedPredefined.length);
    const publicCreate = (o.publicPrivileges?.schemaPublic ?? []).includes('CREATE') || (o.publicPrivileges?.database ?? []).includes('CREATE');
    set(7, { status: elevated.length || publicCreate ? 'FINDING' : 'VERIFIED', basis: ['OBSERVED'], facts: { ...o, assessmentRole: db.preflight?.verdict, assessmentRoleWarnings: (db.preflight?.warnings ?? []).map((w) => w.code) },
      reasons: [...(elevated.length ? [`${elevated.length} owner / application role(s) with elevated attributes (proposal: narrow; no role is changed in 7B)`] : []), ...(publicCreate ? ['PUBLIC holds CREATE on the database or schema public'] : []), ...(!elevated.length && !publicCreate ? ['no elevated attribute on the owner / application roles'] : [])],
      ...(o.applicationRolesDeclared ? {} : { manualInputRequired: ['applicationRoles in the target file (otherwise the table owners stand for the application role)'] }) });
  }
  // 8 — BD-02 configuration
  {
    const c = pv?.app?.config ?? null; const a = inp.config ?? {};
    const checks = {};
    if (c) {
      checks['C-01'] = c.values?.NODE_ENV === 'production' ? 'VERIFIED' : c.values?.NODE_ENV === undefined ? 'BLOCKED' : 'FINDING';
      const secretNames = ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'JWT_REFRESH_DIGEST_SECRET', 'FINANCE_PREVIEW_SECRET'];
      const present = secretNames.every((k) => c.secrets?.[k]?.present);
      const plaintext = Object.entries(c.secrets ?? {}).filter(([, v]) => v.present && v.type !== 'SECRET').map(([k]) => k);
      checks['C-02'] = !present ? 'FINDING' : plaintext.length ? 'FINDING' : a.C02_secretsDistinctAndLongEnough === true ? 'VERIFIED' : a.C02_secretsDistinctAndLongEnough === false ? 'FINDING' : 'BLOCKED';
      checks['C-03'] = c.values?.JWT_REFRESH_EXPIRES_IN === undefined || /^\d+[smhd]?$/.test(c.values.JWT_REFRESH_EXPIRES_IN) ? 'VERIFIED' : 'FINDING';
      checks['C-07'] = ['s3', 'spaces', 'do-spaces', 'S3', 'SPACES'].includes(c.values?.UPLOAD_STORAGE_DRIVER) && c.secrets?.DO_SPACES_ACCESS_KEY?.present ? 'VERIFIED' : c.values?.UPLOAD_STORAGE_DRIVER === undefined ? 'BLOCKED' : 'FINDING';
      checks['C-08'] = c.values?.BACKUP_ENGINE !== undefined || c.secrets?.BACKUP_SPACES_ACCESS_KEY?.present ? 'VERIFIED' : 'FINDING';
      checks['C-09'] = c.secrets?.RESEND_API_KEY?.present || c.values?.SMTP_FROM !== undefined ? 'VERIFIED' : 'FINDING';
      if (plaintext.length) checks.plaintextSecrets = plaintext;
      const fe = pv?.app?.frontend;
      if (fe?.staticSites) { checks['FE-01'] = fe.secretLikeNames.length ? 'FINDING' : 'VERIFIED'; if (fe.secretLikeNames.length) checks.frontendSecretLikeNames = fe.secretLikeNames; }
    }
    for (const k of ['C-04', 'C-05', 'C-06']) checks[k] = a[`${k.replace('-', '')}_decided`] === true ? 'VERIFIED' : 'BLOCKED';
    const statuses = Object.entries(checks).filter(([k]) => /^(C|FE)-\d\d$/.test(k)).map(([, v]) => v);
    set(8, c ? { status: merge(Object.keys(checks).filter((k) => /^C-\d\d$/.test(k)).length >= 9 ? statuses : [...statuses, 'BLOCKED']), basis: ['OBSERVED', ...(Object.keys(a).length ? ['MANUAL_ATTESTATION'] : [])], facts: { checks, recordedValues: c.values ?? {}, secretPresence: Object.fromEntries(Object.entries(c.secrets ?? {}).map(([k, v]) => [k, { present: v.present, type: v.type }])) }, reasons: [...Object.entries(checks).filter(([k, v]) => /^(C|FE)-\d\d$/.test(k) && v === 'FINDING').map(([k]) => `${k}: FINDING${k === 'C-02' && checks.plaintextSecrets ? ` (secret stored as a plain variable: ${checks.plaintextSecrets.join(', ')} — name only, value not copied)` : ''}${k === 'FE-01' ? ` (secret-looking build-time variable in the frontend, shipped to browsers: ${checks.frontendSecretLikeNames.join(', ')} — name only)` : ''}`), 'C-04 – C-06 compare with the BD-02 decision (pending): VERIFIED only when the operator input marks the decided value as matched'], manualInputRequired: statuses.includes('BLOCKED') ? ['config.C02_secretsDistinctAndLongEnough', 'config.C04_decided / C05_decided / C06_decided (operator-input.json)'] : [] }
      : blocked('no provider app-spec export', { manualInputRequired: ['provider/app.json (doctl apps get <id> -o json)', 'operator-input.json config attestations'] }));
  }
  // 9 — BD-44 topology
  {
    const t = inp.topology ?? {};
    const answered = ['T01_proxyChain', 'T02_trustProxy', 'T03_instances', 'T04_sharedThrottleStore'].filter((k) => t[k] !== undefined && t[k] !== null && t[k] !== '');
    const instances = pv?.app?.instanceCount ?? t.T03_instances ?? null;
    if (answered.length < 4) set(9, blocked('topology questions T-01 – T-04 not all answered', { manualInputRequired: ['topology.T01_proxyChain, T02_trustProxy, T03_instances, T04_sharedThrottleStore (operator-input.json)'], facts: { observedInstanceCount: pv?.app?.instanceCount ?? null } }));
    else {
      const perInstance = Number(instances) > 1 && t.T04_sharedThrottleStore !== true;
      const noTrust = String(t.T01_proxyChain).trim() !== '' && ['none', 'false', 'unset', 'unknown', ''].includes(String(t.T02_trustProxy).toLowerCase());
      set(9, { status: perInstance || noTrust ? 'FINDING' : 'VERIFIED', basis: ['MANUAL_ATTESTATION', ...(pv?.app?.instanceCount ? ['OBSERVED'] : [])], facts: { instances, sharedStore: t.T04_sharedThrottleStore, trustProxy: t.T02_trustProxy, proxyChainDescribed: true },
        reasons: [...(perInstance ? ['in-memory throttling with more than one instance: limits are per instance'] : []), ...(noTrust ? ['behind a proxy without trust proxy: every client shares the ingress IP for throttling'] : []), ...(!perInstance && !noTrust ? ['topology consistent with the in-memory throttler'] : [])] });
    }
  }
  // 10 / 28 — tenantless
  if (!q('Q-10') || !q('Q-10').out?.users?.unlinked) { set(10, blocked(dbReason('Q-10'))); set(28, blocked(dbReason('Q-10'))); }
  else {
    const o = q('Q-10').out; const n = o.users.unlinked.count + (o.agenciesWithoutTenant?.count ?? 0);
    const r = { status: q('Q-10').status !== 'OK' ? 'BLOCKED' : n ? 'FINDING' : 'VERIFIED', basis: ['OBSERVED'], facts: { unlinkedUsers: o.users.unlinked.count, membershipOnly: o.users.membershipOnly.count, platformOnly: o.users.platformOnly.count, agenciesWithoutTenant: o.agenciesWithoutTenant?.count ?? null }, reasons: [n ? 'tenantless accounts / agencies exist (BD-45 case-by-case; none is assigned automatically)' : 'no tenantless account or agency'] };
    set(10, r); set(28, { ...r, reasons: ['= item 10', ...r.reasons] });
  }
  // 11, 23 – 26 — grants
  {
    const o = q('Q-11')?.out; const pre = o?.preRbacDefaults; const fin = o?.finalMatrix;
    if (!pre || pre.status !== 'OK') { for (const n of [11, 23, 24, 25]) set(n, blocked(dbReason('Q-11'))); set(26, blocked(dbReason('Q-11'))); }
    else {
      const extra = pre.roles.reduce((s, r) => s + (r.extraGrants ? r.extraGrants.unknownOrigin.length + r.extraGrants.recordedCustomGrant.length : 0), 0);
      const miss = pre.roles.reduce((s, r) => s + (r.missingDefaults ? r.missingDefaults.unknownHistory.length + r.missingDefaults.recordedRevocation.length : 0), 0);
      const absent = pre.roles.filter((r) => r.status === 'ABSENT').length; const custom = pre.customRoles.length;
      set(11, { status: extra || miss || absent || custom ? 'FINDING' : 'VERIFIED', basis: ['OBSERVED'], facts: { comparedWith: 'pre-RBAC defaults (expected current state)', roles: pre.roles.length, matching: pre.summary.matching, extraGrants: extra, missingDefaults: miss, absentCatalogRoles: absent, customRoles: custom, definitionsNotRegistered: pre.definitions.notRegistered.length, definitionsOutsideCatalog: pre.definitions.outsideCatalog.length }, reasons: [extra || miss || absent || custom ? 'production grants differ from the pre-RBAC defaults' : 'grants equal the pre-RBAC defaults'] });
      set(23, fin?.status === 'OK' ? { status: 'VERIFIED', basis: ['OBSERVED'], facts: { comparedWith: 'final matrix (permission-catalog.json)', perRole: fin.roles.map((r) => ({ name: r.name, status: r.status, grants: r.grants, toAdd: r.missingDefaults ? r.missingDefaults.unknownHistory.length + r.missingDefaults.recordedRevocation.length : null, toReview: r.extraGrants ? r.extraGrants.unknownOrigin.length + r.extraGrants.recordedCustomGrant.length : null, fingerprint: r.grantFingerprint })), grantSetSha256: fin.grantSetSha256 }, reasons: ['current grants observed with per-role fingerprints; differences to the final matrix are expected and are applied only by approved change sets'] } : blocked('final-matrix comparison failed'));
      set(24, { status: extra || custom ? 'FINDING' : 'VERIFIED', basis: ['OBSERVED'], facts: { extraGrants: pre.roles.filter((r) => r.extraGrants && (r.extraGrants.unknownOrigin.length || r.extraGrants.recordedCustomGrant.length)).map((r) => ({ role: r.name, unknownOrigin: r.extraGrants.unknownOrigin, recorded: r.extraGrants.recordedCustomGrant })), customRoles: pre.customRoles, customRoleHolders: o.customRoleHolders }, reasons: [extra || custom ? 'custom grants / roles exist: each needs a keep / change decision (item 26); never removed automatically' : 'no custom grant'] });
      set(25, { status: miss ? 'FINDING' : 'VERIFIED', basis: ['OBSERVED'], facts: { missingDefaults: pre.roles.filter((r) => r.missingDefaults && (r.missingDefaults.unknownHistory.length || r.missingDefaults.recordedRevocation.length)).map((r) => ({ role: r.name, unknownHistory: r.missingDefaults.unknownHistory, recorded: r.missingDefaults.recordedRevocation })) }, reasons: [miss ? 'revoked defaults exist: never re-granted automatically' : 'no revoked default'] });
      const need = extra || miss || custom;
      const dec = inp.grantIntentDecisions ?? {};
      set(26, !need ? { status: 'NOT_APPLICABLE', basis: ['OBSERVED'], reasons: ['no custom grant, revocation or custom role to decide'] }
        : dec.recorded === true ? { status: 'VERIFIED', basis: ['OBSERVED', 'MANUAL_ATTESTATION'], facts: { decisionReference: String(dec.reference ?? '').slice(0, 80) }, reasons: ['business-owner decisions recorded outside the bundle'] }
          : blocked('business-owner intent for each unknown-origin entry not recorded', { basis: ['OBSERVED'], manualInputRequired: ['grantIntentDecisions.recorded + reference (operator-input.json): keep / change / no decision per entry of items 24 and 25'] }));
    }
  }
  // 12, 30 – 32 — explicit holders
  {
    const o = q('Q-12')?.out; const plan = inp.explicitGrantPlan ?? {};
    const NEW = ['attendance:lock', 'tenants:manage-members', 'company-profiles:read', 'company-profiles:create', 'company-profiles:update', 'company-profiles:delete'];
    const evalPerms = (n, perms) => {
      if (!o) return set(n, blocked(dbReason('Q-12')));
      const facts = Object.fromEntries(perms.map((p) => [p, o[p]]));
      if (perms.some((p) => !o[p] || o[p].status)) return set(n, blocked(dbReason('Q-12'), { facts }));
      const outOfBand = perms.filter((p) => NEW.includes(p) && (o[p].registered || o[p].roles.length));
      const decided = perms.every((p) => plan[p]?.decided === true);
      if (outOfBand.length) return set(n, { status: 'FINDING', basis: ['OBSERVED'], facts, reasons: [`permission(s) introduced by the release already present: ${outOfBand.join(', ')}`] });
      if (!decided) return set(n, blocked('product-owner input (who must hold it after the upgrade) not recorded', { basis: ['OBSERVED'], facts, manualInputRequired: perms.map((p) => `explicitGrantPlan["${p}"].decided + holders (operator-input.json)`) }));
      set(n, { status: 'VERIFIED', basis: ['OBSERVED', 'MANUAL_ATTESTATION'], facts: { ...facts, plan: Object.fromEntries(perms.map((p) => [p, { holders: (plan[p].holders ?? []).length }])) }, reasons: ['current holders observed; the intended holders are recorded (no grant is made)'] });
    };
    evalPerms(12, ['finance:bulk-create']); evalPerms(30, ['finance:bulk-create']); evalPerms(31, ['attendance:lock']);
    evalPerms(32, ['recycle-bin:restore', 'tenants:manage-members', 'company-profiles:read', 'company-profiles:create', 'company-profiles:update', 'company-profiles:delete']);
  }
  // 13 — payroll locks
  if (!q('Q-13') || typeof q('Q-13').out?.kinds !== 'object' || q('Q-13').out.kinds.status) set(13, blocked(dbReason('Q-13')));
  else {
    const o = q('Q-13').out; const g = o.kinds.LEGACY_GLOBAL ?? 0; const d = o.duplicateGroups?.status ? null : sum(o.duplicateGroups);
    set(13, { status: g || d ? 'FINDING' : d === null ? 'BLOCKED' : 'VERIFIED', basis: ['OBSERVED'], facts: o, reasons: [g ? `${g} legacy global lock(s): semantics decision pending` : 'no legacy global lock', ...(d ? [`${d} duplicate lock group(s)`] : [])] });
  }
  // 14 — tenant-stamp conflicts
  {
    const cats = q('Q-14')?.out?.categories; const att = q('Q-13')?.out?.employeeLockAttribution;
    if (!cats) set(14, blocked(dbReason('Q-14')));
    else {
      const counts = Object.entries(cats).filter(([, v]) => typeof v === 'number');
      const bad = counts.filter(([, v]) => v > 0);
      const attBad = att && !att.status ? Object.entries(att).filter(([k, v]) => k !== 'CONSISTENT' && k !== 'LEGACY_NULL_STAMP' && v > 0) : [];
      const incomplete = Object.entries(cats).filter(([, v]) => typeof v !== 'number').map(([k, v]) => `${k}: ${v.status}`);
      set(14, { status: bad.length || attBad.length ? 'FINDING' : incomplete.length ? 'BLOCKED' : 'VERIFIED', basis: ['OBSERVED'], facts: { categories: cats, payrollLockAttribution: att ?? null }, reasons: [...(bad.length || attBad.length ? [`conflicts in: ${[...bad, ...attBad].map(([k]) => k).join(', ')} (BD-09 remediation pending; nothing is changed)`] : []), ...(incomplete.length ? [`not observed: ${incomplete.join('; ')}`] : []), ...(!bad.length && !attBad.length && !incomplete.length ? ['no tenant-stamp conflict'] : [])] });
    }
  }
  // 15 — termination links
  if (!ok('Q-15')) set(15, blocked(dbReason('Q-15')));
  else {
    const o = q('Q-15').out; const anomalies = Object.entries(o.classes).filter(([k, v]) => !['REVIEWABLE', 'ALREADY_LINKED'].includes(k) && v > 0);
    const link = typeof o.existingLinks === 'object' ? (o.existingLinks.sameAsContractDocument ?? 0) + (o.existingLinks.missingDocument ?? 0) : 0;
    set(15, { status: anomalies.length || link ? 'FINDING' : 'VERIFIED', basis: ['OBSERVED'], facts: o, reasons: [anomalies.length || link ? `anomalies: ${anomalies.map(([k]) => k).join(', ')}${link ? ' + existing link anomalies' : ''}` : 'no anomaly', `${o.classes.REVIEWABLE ?? 0} candidate(s) for manual review (TW-006; never linked automatically)`] });
  }
  // 16 — workflow notes
  if (!q('Q-16') || !q('Q-16').out?.totals || q('Q-16').out.totals.status) set(16, blocked(dbReason('Q-16')));
  else {
    const o = q('Q-16').out; const bad = (typeof o.withoutAuthor === 'number' ? o.withoutAuthor : 0) + (typeof o.conflictingAttribution === 'number' ? o.conflictingAttribution : 0);
    const incomplete = typeof o.withoutAuthor !== 'number' || typeof o.conflictingAttribution !== 'number';
    set(16, { status: bad ? 'FINDING' : incomplete ? 'BLOCKED' : 'VERIFIED', basis: ['OBSERVED'], facts: o, reasons: [bad ? 'stage notes without author or with conflicting attribution' : incomplete ? 'part of the note checks not observed' : 'no author / attribution problem', `${o.totals.stageNotes} legacy stage note(s); backfill needs a separate authorization`] });
  }
  // 17 — document types
  if (!q('Q-17') || !q('Q-17').out?.summary) set(17, blocked(dbReason('Q-17')));
  else { const s = q('Q-17').out.summary; const bad = s.TYPE_DELETED + s.AMBIGUOUS + s.UNRESOLVED + s.MALFORMED + s.DUPLICATE; set(17, { status: bad ? 'FINDING' : q('Q-17').status === 'OK' ? 'VERIFIED' : 'BLOCKED', basis: ['OBSERVED'], facts: q('Q-17').out, reasons: [bad ? `${bad} reference(s) that do not resolve to exactly one document type (F-1 reconciliation)` : 'every reference resolves'] }); }
  // 18 — digest deferral
  if (!ok('Q-18')) set(18, blocked(dbReason('Q-18')));
  else { const o = q('Q-18').out; set(18, { status: o.present && !o.valid ? 'FINDING' : 'VERIFIED', basis: ['OBSERVED'], facts: o, reasons: [!o.present ? 'no legacy deferral' : !o.valid ? 'deferral value is not a valid instant' : o.pending ? 'a valid pending deferral exists: adopted once by the release (C3)' : 'deferral present but already past'] }); }
  // 19 – 20 — storage
  {
    const l = st?.listing; const b = st?.bucket;
    if (!l) set(19, blocked('no storage metadata listing', { manualInputRequired: ['storage step (assess-storage) with a read-only key'] }));
    else {
      const exposed = Object.entries(l.classes ?? {}).filter(([cls, v]) => cls !== 'public-asset' && (v.publicRead ?? 0) > 0);
      set(19, { status: exposed.length ? 'FINDING' : l.truncated || l.aclUnknown ? 'BLOCKED' : 'VERIFIED', basis: ['OBSERVED'], facts: l, reasons: [exposed.length ? `confidential / personal objects with a public-read ACL: ${exposed.map(([k, v]) => `${k} ${v.publicRead}`).join(', ')} (SEC-16 conversion needs its own authorization)` : l.truncated ? 'listing truncated at the object limit' : l.aclUnknown ? `${l.aclUnknown} object ACL(s) not read` : 'no confidential object is public-read'] });
    }
    if (!b) set(20, blocked('no bucket metadata', { manualInputRequired: ['storage step (assess-storage) with a read-only key, or the provider console checklist P-05'] }));
    else { const pub = b.policy?.publicReadStatements > 0 || b.acl?.publicRead || b.acl?.publicWrite; set(20, { status: pub ? 'FINDING' : b.incomplete ? 'BLOCKED' : 'VERIFIED', basis: ['OBSERVED'], facts: b, reasons: [pub ? 'the bucket policy or ACL grants public access' : 'no public bucket-level grant'] }); }
  }
  // 21 — CDN
  {
    const cdn = pv?.cdn; const a = inp.cdn ?? {};
    if (!cdn) set(21, blocked('no CDN export', { manualInputRequired: ['provider/cdn.json (doctl compute cdn list -o json) or provider checklist P-06'] }));
    else {
      const fronts = cdn.endpoints.filter((e) => e.originIsBucket);
      const cached = a.formerlyPublicObjectsMayBeCached;
      set(21, { status: fronts.length && cached === true ? 'FINDING' : fronts.length && cached == null ? 'BLOCKED' : 'VERIFIED', basis: ['OBSERVED', ...(cached != null ? ['MANUAL_ATTESTATION'] : [])], facts: { endpoints: cdn.endpoints.length, frontingBucket: fronts.length, ttls: fronts.map((e) => e.ttl) }, reasons: [fronts.length ? 'a CDN fronts the bucket: formerly public objects may stay cached until purged' : 'no CDN in front of the bucket'], manualInputRequired: fronts.length && cached == null ? ['cdn.formerlyPublicObjectsMayBeCached (operator-input.json)'] : [] });
    }
  }
  // 22 — backups (metadata)
  {
    const maxAge = Number(inp.backups?.maxAgeHours ?? 48);
    const app = q('Q-22')?.out?.newestCompleted; const prov = pv?.databaseBackups?.newest;
    const parts22 = []; const facts = { maxAgeHours: maxAge };
    if (app && !app.status) { facts.applicationRegister = app; parts22.push(app.ageHours <= maxAge && app.checksumPresent && app.verifyResult === 'VERIFIED' && !app.fileMissing ? 'VERIFIED' : 'FINDING'); }
    if (prov) { facts.providerManagedBackups = prov; parts22.push(prov.ageHours <= maxAge ? 'VERIFIED' : 'FINDING'); }
    if (st?.backupBucket) facts.backupBucket = st.backupBucket;
    if (st?.backupBucket?.publicRead) parts22.push('FINDING');
    set(22, parts22.length ? { status: parts22.includes('FINDING') ? 'FINDING' : 'VERIFIED', basis: ['OBSERVED'], facts, restorePart: 'DEFERRED_BY_AUTHORIZATION', reasons: ['metadata only; no backup was started, downloaded or restored', ...(parts22.includes('FINDING') ? ['newest backup older than the limit, unverified, missing or public'] : [])] }
      : blocked('no backup metadata (application register empty or unreadable; no provider export)', { restorePart: 'DEFERRED_BY_AUTHORIZATION', facts }));
  }
  // 27 — overrides
  if (!q('Q-27') || q('Q-27').out?.membershipPermissionOverrides?.count === undefined) set(27, blocked(dbReason('Q-27')));
  else { const o = q('Q-27').out; set(27, { status: o.membershipPermissionOverrides.count > 0 ? 'FINDING' : q('Q-27').status === 'OK' ? 'VERIFIED' : 'BLOCKED', basis: ['OBSERVED'], facts: o, reasons: [o.membershipPermissionOverrides.count > 0 ? 'membership_permission_overrides has rows although inactive (REV-080 decision pending)' : 'membership overrides empty; agency overrides inventoried'] }); }
  // 29 — administrators
  if (!ok('Q-29')) set(29, blocked(dbReason('Q-29')));
  else {
    const o = q('Q-29').out; const dep = res[1]?.facts?.matches === 'BASELINE' && res[1].status === 'VERIFIED';
    const cur = o.semantics.current;
    const facts = { ...o, perTenant: o.perTenant };
    if (!dep) set(29, { status: 'BLOCKED', basis: ['APPROXIMATION', 'PROJECTION'], facts, reasons: ['current semantics are an APPROXIMATION until the deployed revision is confirmed as the baseline (item 1)', `projection at cutover: ${o.semantics.atCutover.tenantsWithZero} of ${o.activeTenants} active tenant(s) without an administrator (PROJECTION, not a verification)`] });
    else set(29, { status: cur.tenantsWithZero ? 'FINDING' : 'VERIFIED', basis: ['OBSERVED', 'PROJECTION'], facts, reasons: [`current semantics (deployed baseline rule): ${cur.tenantsWithZero} active tenant(s) without an administrator, ${cur.tenantsWithOne} with exactly one`, `projection at cutover: ${o.semantics.atCutover.tenantsWithZero} without (expected for every tenant whose administrators lack tenants:manage-members until CS-T1); after CS-T1: ${o.semantics.afterCsT1.tenantsWithZero} without (PROJECTION, not a verification)`] });
  }
  set(33, { status: 'NOT_EXECUTED', basis: ['NOT_OBSERVED'], reasons: ['change-set proposals are review documents written from items 23 – 32 by the reviewer; permission-admin.mjs is never run against production'] });
  set(36, { status: 'DEFERRED_BY_AUTHORIZATION', basis: ['NOT_OBSERVED'], reasons: ['requires a restored copy, migrations on it and starting the application on it: excluded (doc 87 §2)'] });

  return ITEMS.map((it) => {
    const r = res[it.n] ?? blocked('not evaluated');
    // Invariants: a projection or approximation alone never verifies an item.
    if (r.status === 'VERIFIED' && !r.basis.some((b) => b === 'OBSERVED' || b === 'MANUAL_ATTESTATION')) { r.status = 'BLOCKED'; r.reasons.push('no observed or attested basis'); }
    return { item: it.n, id: it.id, title: it.title, method: it.method, ...r };
  });
}

export function totals(items) {
  const t = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const i of items) t[i.status]++;
  return t;
}
