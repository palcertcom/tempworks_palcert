// Phase 7A-RBAC Package D (D1) — read-only reconciliation of the 252
// (role × route) default-grant gaps of Phase 7A (evidence/phase7a/authz/
// gap-classes.json) against the CURRENT code and the FINAL catalog.
//
// For every gap it re-derives, statically, what the route requires now
// (route-authorization-inventory.mjs) and whether the role reaches it with
// its final default grants, then assigns exactly one outcome:
//
//   APPROVED_GRANT         reachable through the originally missing permission,
//                          now a default grant with an approval reference.
//   OWN_ACCOUNT            an own-account route (S-1): no users:* needed.
//   CORRECTED_DECLARATION  the route declaration was corrected (D-02 class 4);
//                          reachability then follows the decisions.
//   NARROWER_PERMISSION    the route now needs a narrower / dedicated
//                          permission (explicit-only or new capability).
//   INTENTIONAL_DENIAL     not reachable by default, by an approved decision.
//   PENDING_BLOCKED        needs a decision outside the seventeen approved.
//
// No pair is dropped: the output has one row per input gap, and the tool
// fails if a class-3 (intentional denial) pair became reachable or a
// reachable APPROVED_GRANT carries no approval reference.
//
//   node reconcile-gaps.mjs <backendDir> <outJson> <outMd>
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const [backendArg, outJson, outMd] = process.argv.slice(2);
const BACKEND = resolve(backendArg);
const gaps = JSON.parse(readFileSync(resolve(HERE, '../../phase7a/authz/gap-classes.json'), 'utf8')).gaps;
const catalog = JSON.parse(readFileSync(join(BACKEND, 'prisma/permissions/permission-catalog.json'), 'utf8'));

const invFile = join(mkdtempSync(join(tmpdir(), 'tw-recon-')), 'routes.json');
const inv = spawnSync(process.execPath, [join(BACKEND, 'scripts/security/route-authorization-inventory.mjs'), '--check', `--json=${invFile}`], { encoding: 'utf8' });
if (inv.status !== 0) { console.error(inv.stderr || inv.stdout); process.exit(1); }
const routes = Object.fromEntries(JSON.parse(readFileSync(invFile, 'utf8')).routes.map((r) => [`${r.method} ${r.path}`, r]));

const grants = Object.fromEntries(catalog.roles.map((r) => [r.name, new Set(r.permissions)]));
const explicitOnly = new Set(catalog.explicitOnly ?? []);
const DEDICATED = new Set(['applicants:request-delete', 'company-profiles:read', 'company-profiles:create', 'company-profiles:update', 'company-profiles:delete', 'recycle-bin:restore', 'attendance:lock']);

// Items that need a decision outside the seventeen approved ones (recorded, not guessed).
const PENDING = {
  'HR Manager|GET /contracts/settings/document-types': 'The contract document-type setting is GLOBAL platform configuration (BD-48: settings:* stays platform configuration). R-04 covers company profiles only; whether HR may READ this global list for its contract forms is not among the approved decisions. No grant made.',
};

function decisionOf(g, route) {
  const p = route?.path ?? g.route.split(' ')[1];
  if (g.cls === 2) return 'S-1';
  if (p.startsWith('/attendance/locked-periods')) return 'R-02';
  if (g.route === 'POST /agencies') return 'R-01';
  if (p.startsWith('/company-profiles')) return 'R-04';
  if (p.includes('/restore') && p.startsWith('/recycle-bin')) return 'R-05';
  if (p.startsWith('/vehicles')) return 'R-06';
  if (g.role === 'Recruiter' && p.startsWith('/attendance')) return 'R-07';
  if (g.role === 'Compliance Officer' && /^\/workflow\/(work-permits|visas)/.test(p)) return 'R-08';
  if (g.role === 'Finance' && p.startsWith('/documents')) return 'R-09';
  if (p.includes('delete-request')) return 'R-10';
  if (g.role === 'Read Only') return 'R-11';
  if (g.role === 'HR Manager' && /^finance:/.test(g.missing)) return 'R-03';
  if (/^\/tenants\/.*\/members/.test(p)) return 'D-01';
  if (/^\/users(\/bulk-import)?$/.test(p) && g.route.startsWith('POST')) return 'D-03';
  return `D-02 class ${g.cls}`;
}

const rows = [];
const problems = [];
for (const g of gaps) {
  const route = routes[g.route];
  const base = { role: g.role, route: g.route, originallyMissing: g.missing, originalClass: g.cls, function: g.fn };
  if (!route) { problems.push(`route vanished: ${g.route}`); rows.push({ ...base, outcome: 'PENDING_BLOCKED', decision: 'n/a', note: 'route not found in the current inventory' }); continue; }
  const decision = decisionOf(g, route);
  const roleKnown = !!grants[g.role];
  const listed = route.roles.length === 0 || route.roles.includes(g.role);
  const via = route.permissions.length === 0 ? [] : route.permissions.filter((p) => grants[g.role]?.has(p));
  const holds = route.permissions.length === 0 || via.length > 0;
  const reachable = roleKnown && listed && holds && !route.platformOnly && !route.ownAccount;
  const now = { requiredRoles: route.roles, requiredPermissions: route.permissions, platformOnly: route.platformOnly ?? null, roleListed: listed, reachableByDefault: reachable, via };
  let outcome; let note = '';
  const key = `${g.role}|${g.route}`;
  if (route.ownAccount) { outcome = 'OWN_ACCOUNT'; note = 'own-account route: identity-bound, no users:* permission (S-1)'; }
  else if (PENDING[key]) { outcome = 'PENDING_BLOCKED'; note = PENDING[key]; }
  else if (g.cls === 4) {
    outcome = 'CORRECTED_DECLARATION';
    note = !roleKnown ? `the non-existent role "${g.role}" was removed from the declaration`
      : reachable ? `declaration now ${route.permissions.join(' / ')}; reachable` : `declaration now ${route.permissions.join(' / ')}${route.roles.length ? ` for ${route.roles.join(', ')}` : ''}; not reachable for ${g.role} by ${decision}`;
  } else if (reachable) {
    const missing = g.missing.split(',').map((x) => x.trim());
    const narrower = !via.some((p) => missing.includes(p)) || via.some((p) => DEDICATED.has(p));
    if (narrower) { outcome = 'NARROWER_PERMISSION'; note = `reachable through ${via.join(', ')} instead of ${g.missing}`; }
    else {
      outcome = 'APPROVED_GRANT';
      const approval = via.map((p) => catalog.approvals?.[`${g.role}|${p}`]).find(Boolean);
      now.approval = approval ?? null;
      if (!approval) problems.push(`approved grant without approval reference: ${key} via ${via.join(',')}`);
      note = `default grant ${via.join(', ')} (${approval ?? 'NO APPROVAL'})`;
    }
  } else if (route.permissions.some((p) => explicitOnly.has(p))) {
    outcome = 'NARROWER_PERMISSION'; note = `route now needs the explicit-only ${route.permissions.filter((p) => explicitOnly.has(p)).join(', ')} (no default grant; explicit custom grant only)`;
  } else {
    outcome = 'INTENTIONAL_DENIAL';
    note = !listed ? `role not listed on the route (${route.roles.join(', ') || 'permission-only'})` : route.platformOnly ? `platform-only (${route.platformOnly})` : `no default grant of ${route.permissions.join(' / ')} (${decision}); an explicit custom grant remains possible where the role is listed`;
  }
  if (g.cls === 3 && reachable) problems.push(`class-3 intentional denial is reachable: ${key}`);
  rows.push({ ...base, outcome, decision, now, note });
}

const count = (f) => rows.reduce((m, r) => { const k = f(r); m[k] = (m[k] ?? 0) + 1; return m; }, {});
const summary = { gaps: gaps.length, rows: rows.length, byOutcome: count((r) => r.outcome), byOriginalClass: count((r) => `class ${r.originalClass}`), byDecision: count((r) => r.decision), reachableByDefault: rows.filter((r) => r.now?.reachableByDefault).length, problems };
writeFileSync(outJson, JSON.stringify({ kind: 'tempworks-rbac-gap-reconciliation', generatedFrom: ['evidence/phase7a/authz/gap-classes.json', 'scripts/security/route-authorization-inventory.mjs (current tree)', 'prisma/permissions/permission-catalog.json (final matrix)'], summary, rows }, null, 2) + '\n');

const L = ['# Phase 7A-RBAC D1 — reconciliation of the 252 default-grant gaps', '', 'Generated by `reconcile-gaps.mjs` (read-only) from the Phase 7A gap inventory, the current route declarations and the final catalog. One row per original (role × route) pair; none is dropped.', '',
  `Pairs: **${rows.length}** of ${gaps.length}. Problems: **${problems.length}**${problems.length ? ` — ${problems.join('; ')}` : ''}.`, '',
  '| Outcome | Pairs |', '|---|---|', ...Object.entries(summary.byOutcome).sort().map(([k, v]) => `| ${k} | ${v} |`), '',
  '| Original class | Pairs |', '|---|---|', ...Object.entries(summary.byOriginalClass).sort().map(([k, v]) => `| ${k} | ${v} |`), '',
  '| Decision | Pairs |', '|---|---|', ...Object.entries(summary.byDecision).sort().map(([k, v]) => `| ${k} | ${v} |`), '',
  '| # | Class | Role | Route | Missing (7A) | Outcome | Decision | Now requires | Default reach | Note |', '|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map((r, i) => `| ${i + 1} | ${r.originalClass} | ${r.role} | \`${r.route}\` | \`${r.originallyMissing}\` | ${r.outcome} | ${r.decision} | ${r.now ? `${r.now.platformOnly ? `platform ${r.now.platformOnly} + ` : ''}${r.now.requiredPermissions.map((p) => `\`${p}\``).join(' / ') || '—'}` : '—'} | ${r.now?.reachableByDefault ? 'yes' : 'no'} | ${r.note.replace(/\|/g, '\\|')} |`)];
writeFileSync(outMd, L.join('\n') + '\n');
console.log(JSON.stringify(summary, null, 1));
process.exit(problems.length ? 1 : 0);
