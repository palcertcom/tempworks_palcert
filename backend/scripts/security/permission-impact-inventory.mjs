#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Phase 7A-RBAC (REV-079) — permission IMPACT inventory. Read-only, static;
// touches no database.
//
//   node scripts/security/permission-impact-inventory.mjs \
//        [--from=<catalog.json>] [--to=<catalog.json>] [--json=<file>] [--md=<file>]
//
// Defaults: --from = prisma/permissions/permission-catalog.pre-rbac.json (the
// defaults before Phase 7A-RBAC), --to = prisma/permissions/permission-catalog.json.
//
// A grant does not only open the routes of the gap group it came from. For
// every (role, permission) the two catalogs differ on, this lists:
//   * holders before / after, the newly affected role;
//   * EVERY backend route the change makes newly reachable (or unreachable)
//     for that role — role+permission, permission-only and PlatformOnly
//     compositions, class-inherited metadata included (route inventory),
//     with markers: export / report / protected file / financial /
//     confidential / aggregate (multi-tenant) read / platform level needed;
//   * backend references OUTSIDE controllers (service-level capability checks,
//     report data sources, notification audiences, background jobs, document
//     policy) — file:line, by category;
//   * frontend references (navigation items, `can`/`canView`/... action
//     checks), and dynamic checks the static scan cannot resolve;
//   * tenant scope (roles are global: every tenant where the role is held),
//     the approval reference recorded in the target catalog, and the
//     remaining uncertainty.
// ─────────────────────────────────────────────────────────────────────────────
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ROOT = resolve(BACKEND, '..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true]; }));
const fromPath = args.from ?? join(BACKEND, 'prisma', 'permissions', 'permission-catalog.pre-rbac.json');
const toPath = args.to ?? join(BACKEND, 'prisma', 'permissions', 'permission-catalog.json');
const from = JSON.parse(readFileSync(fromPath, 'utf8'));
const to = JSON.parse(readFileSync(toPath, 'utf8'));

// ── route inventory (static, includes inherited metadata) ───────────────────
const invFile = join(mkdtempSync(join(tmpdir(), 'tw-impact-')), 'routes.json');
const inv = spawnSync(process.execPath, [join(BACKEND, 'scripts', 'security', 'route-authorization-inventory.mjs'), '--check', `--json=${invFile}`], { encoding: 'utf8' });
if (inv.status !== 0) { console.error(inv.stderr || inv.stdout); process.exit(1); }
const routes = JSON.parse(readFileSync(invFile, 'utf8')).routes;
rmSync(dirname(invFile), { recursive: true, force: true });

// ── source scan ──────────────────────────────────────────────────────────────
function walk(d, ext, out = []) {
  for (const n of readdirSync(d)) {
    if (n === 'node_modules' || n.startsWith('.')) continue;
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p, ext, out);
    else if (ext.some((e) => n.endsWith(e)) && !n.endsWith('.spec.ts') && !n.endsWith('.test.ts')) out.push(p);
  }
  return out;
}
const PERM_RE = /['"`]([a-z-]+):([a-z-]+)['"`]/g;
const allNames = new Set([...from.permissions, ...to.permissions].map((p) => p.name));
function categorize(rel, line) {
  if (/notification/.test(rel)) return /cron|scheduler|digest/.test(rel) ? 'background-notification' : 'notification-audience';
  if (/\.cron\.ts$|scheduler|worker|job/.test(rel)) return 'background';
  if (/reports?\//.test(rel)) return 'report-data-source';
  if (/document-access\.policy|documents\//.test(rel)) return 'protected-file-policy';
  if (/finance\//.test(rel)) return 'financial-service';
  if (/requirementSatisfied|tenantRoleSatisfies|revalidateActorInTx|requirement/.test(line)) return 'service-capability-check';
  return 'service-reference';
}
const backendRefs = new Map(); // permission → [{file,line,category,text}]
for (const f of walk(join(BACKEND, 'src'), ['.ts'])) {
  if (f.endsWith('.controller.ts')) continue; // controllers: route metadata (above)
  const rel = relative(BACKEND, f);
  readFileSync(f, 'utf8').split('\n').forEach((text, i) => {
    for (const m of text.matchAll(PERM_RE)) {
      const name = `${m[1]}:${m[2]}`;
      if (!allNames.has(name)) continue;
      if (!backendRefs.has(name)) backendRefs.set(name, []);
      backendRefs.get(name).push({ file: rel, line: i + 1, category: categorize(rel, text), text: text.trim().slice(0, 160) });
    }
  });
}
// Frontend: navigation items and action checks.
const frontRefs = new Map(); const frontDynamic = [];
for (const f of walk(join(ROOT, 'src'), ['.ts', '.tsx'])) {
  const rel = relative(ROOT, f);
  readFileSync(f, 'utf8').split('\n').forEach((text, i) => {
    const add = (name, kind) => { if (!frontRefs.has(name)) frontRefs.set(name, []); frontRefs.get(name).push({ file: rel, line: i + 1, kind, text: text.trim().slice(0, 160) }); };
    for (const m of text.matchAll(PERM_RE)) if (allNames.has(`${m[1]}:${m[2]}`)) add(`${m[1]}:${m[2]}`, /Sidebar|nav/i.test(rel) ? 'navigation' : 'action-check');
    for (const m of text.matchAll(/\bcan(View|Create|Edit|Delete)\((['"])([a-z-]+)\2\)/g)) add(`${m[3]}:${{ View: 'read', Create: 'create', Edit: 'update', Delete: 'delete' }[m[1]]}`, 'action-check');
    for (const m of text.matchAll(/\bcan\((['"])([a-z-]+)\1,\s*(['"])([a-z-]+)\3\)/g)) add(`${m[2]}:${m[4]}`, 'action-check');
    if (/\bcan(View|Create|Edit|Delete)?\((?!['"])[^)]*\)/.test(text) && !/const can|=>\s*can\(|function can/.test(text)) frontDynamic.push({ file: rel, line: i + 1, text: text.trim().slice(0, 160) });
  });
}

// ── impact per changed (role, permission) ───────────────────────────────────
const setOf = (cat, role) => new Set(cat.roles.find((r) => r.name === role)?.permissions ?? []);
const holders = (cat, perm) => cat.roles.filter((r) => r.permissions.includes(perm)).map((r) => r.name);
const markers = (r) => {
  const m = [];
  const p = r.path.toLowerCase();
  if (/export|csv|xlsx|download|bulk-download/.test(p) || r.permissions.some((x) => x.endsWith(':export'))) m.push('EXPORT');
  if (/report/.test(p)) m.push('REPORT');
  const seg = p.split('/');
  if (seg.some((x) => /^(files?|download|bulk-download|preview|photos?|images?|attachments?|documents?|upload|signed-url|view)$/.test(x))) m.push('PROTECTED_FILE');
  if (/financ|payroll|salary|deduction|transaction|lock/.test(p) || r.permissions.some((x) => x.startsWith('finance:'))) m.push('FINANCIAL');
  if (/note|document|visa|permit|passport|medical|contract|termination|audit|logs/.test(p)) m.push('CONFIDENTIAL');
  if (r.aggregateRead) m.push('AGGREGATE_TENANT_READ');
  if (r.platformOnly) m.push(`NEEDS_PLATFORM_${r.platformOnly}`);
  if (r.method !== 'GET' && r.method !== 'HEAD') m.push('MUTATION');
  return m;
};
/** Can a principal holding `role` with permission set `perms` pass the route's role/permission conditions? */
const reachable = (r, role, perms) => (!r.roles.length || r.roles.includes(role)) && (!r.permissions.length || r.permissions.some((p) => perms.has(p)));

const changes = [];
const roleNames = [...new Set([...from.roles, ...to.roles].map((r) => r.name))];
for (const role of roleNames) {
  const a = setOf(from, role); const b = setOf(to, role);
  for (const perm of [...new Set([...a, ...b])].sort()) {
    if (a.has(perm) === b.has(perm)) continue;
    const op = b.has(perm) ? 'GRANT' : 'REVOKE';
    const affected = routes.filter((r) => r.permissions.includes(perm) && !r.public);
    const newly = affected.filter((r) => reachable(r, role, b) !== reachable(r, role, a));
    const roleBlocked = affected.filter((r) => r.roles.length && !r.roles.includes(role));
    changes.push({
      role, permission: perm, operation: op,
      approval: to.approvals?.[`${role}|${perm}`] ?? null,
      holdersBefore: holders(from, perm), holdersAfter: holders(to, perm),
      tenantScope: 'GLOBAL ROLE: every user holding this role in any tenant (home role or membership role) is affected in that tenant; agency overrides still apply to home roles',
      routes: newly.map((r) => ({ method: r.method, path: r.path, handler: r.handler, composition: r.composition, inherited: r.inherited, markers: markers(r), alsoNeeds: r.permissions.length > 1 ? `any of ${r.permissions.join(', ')}` : undefined })),
      routesDeclaringPermissionButRoleNotListed: roleBlocked.map((r) => `${r.method} ${r.path}`),
      backend: backendRefs.get(perm) ?? [],
      frontend: frontRefs.get(perm) ?? [],
    });
  }
}
for (const c of changes) {
  const m = new Set(c.routes.flatMap((r) => r.markers));
  c.implications = {
    confidential: m.has('CONFIDENTIAL') || m.has('PROTECTED_FILE') || c.backend.some((x) => x.category === 'protected-file-policy'),
    financial: m.has('FINANCIAL') || c.permission.startsWith('finance:') || c.backend.some((x) => x.category === 'financial-service'),
    export: m.has('EXPORT') || c.permission.endsWith(':export'),
    notificationAudience: c.backend.some((x) => /notification/.test(x.category)),
    background: c.backend.some((x) => /background/.test(x.category)),
    platformLevelStillRequired: c.routes.filter((r) => r.markers.some((k) => k.startsWith('NEEDS_PLATFORM'))).map((r) => `${r.method} ${r.path}`),
  };
  c.uncertainty = [
    ...(c.backend.some((x) => x.category === 'service-reference') ? ['service references whose role in authorization is not classified automatically (listed under backend)'] : []),
    ...(frontDynamic.length ? [`${frontDynamic.length} frontend checks use a module variable (dynamic); reviewed manually (doc 85 §B1)`] : []),
    'production grants are unknown (Phase 7B item 11): the effect on an existing installation is computed against its read-only reconciliation report, not against this catalog diff',
  ];
}
const out = { tool: 'permission-impact-inventory', from: relative(BACKEND, fromPath), to: relative(BACKEND, toPath), fromMatrix: from.matrix, toMatrix: to.matrix,
  routeSummary: { total: routes.length }, newPermissions: to.permissions.filter((p) => !from.permissions.some((q) => q.name === p.name)).map((p) => p.name),
  changes, frontendDynamicChecks: frontDynamic,
  summary: { grants: changes.filter((c) => c.operation === 'GRANT').length, revokes: changes.filter((c) => c.operation === 'REVOKE').length,
    newlyReachableRouteGrants: changes.reduce((s, c) => s + (c.operation === 'GRANT' ? c.routes.length : 0), 0),
    withoutApproval: changes.filter((c) => !c.approval).map((c) => `${c.operation} ${c.role} ${c.permission}`) } };
if (args.json) writeFileSync(args.json, JSON.stringify(out, null, 2) + '\n');
if (args.md) {
  const L = ['| Op | Role | Permission | Approval | Newly reachable routes | Markers | Service / notification / background refs | Frontend refs |', '|---|---|---|---|---|---|---|---|'];
  for (const c of changes) {
    const mk = [...new Set(c.routes.flatMap((r) => r.markers))].join(' ');
    L.push(`| ${c.operation} | ${c.role} | \`${c.permission}\` | ${c.approval ?? '**none**'} | ${c.routes.length ? c.routes.map((r) => `${r.method} \`${r.path}\``).join('<br>') : '—'} | ${mk || '—'} | ${c.backend.map((x) => `${x.category} ${x.file}:${x.line}`).join('<br>') || '—'} | ${c.frontend.map((x) => `${x.kind} ${x.file}:${x.line}`).join('<br>') || '—'} |`);
  }
  writeFileSync(args.md, L.join('\n') + '\n');
}
console.log(JSON.stringify(out.summary, null, 2));
