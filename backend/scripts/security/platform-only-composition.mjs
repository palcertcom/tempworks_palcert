#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// platform-only-composition.mjs — Phase 7A-RBAC Package B3 (REV-081).
//
//   node scripts/security/platform-only-composition.mjs [--catalog=<file>] [--json=<file>] [--md=<file>] [--check]
//
// For every @PlatformOnly route (route-authorization-inventory.mjs) this
// derives the AND composition RolesGuard now enforces — platform level AND a
// listed role (if any) AND a declared permission (if any) — and evaluates it
// against the role defaults of a permission catalog:
//   - the four truth-table rows of the approval (platform alone, platform +
//     role, platform + permission, all three) for this route's declarations;
//   - the catalog roles that satisfy role AND permission;
//   - UNUSABLE: no catalog role satisfies the route (it would be reachable by
//     no default role even with the platform level).
// Read-only: it reads source files and the catalog. --check exits 1 if a
// route is unusable.
// ─────────────────────────────────────────────────────────────────────────────
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, '').split('='); return [k, v ?? true]; }));
const catalogPath = resolve(args.catalog ?? join(BACKEND, 'prisma/permissions/permission-catalog.json'));
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));

const tmp = mkdtempSync(join(tmpdir(), 'po-comp-'));
const inv = spawnSync(process.execPath, [join(BACKEND, 'scripts/security/route-authorization-inventory.mjs'), `--json=${join(tmp, 'r.json')}`], { cwd: BACKEND, encoding: 'utf8' });
if (inv.status !== 0) { console.error(inv.stderr); process.exit(2); }
const routes = JSON.parse(readFileSync(join(tmp, 'r.json'), 'utf8')).routes;
rmSync(tmp, { recursive: true, force: true });

const roleGrants = Object.fromEntries(catalog.roles.map((r) => [r.name, new Set(r.permissions)]));
const out = [];
for (const r of routes.filter((x) => x.platformOnly)) {
  const roles = r.roles ?? [];
  const perms = r.permissions ?? [];
  const hasR = roles.length > 0, hasP = perms.length > 0;
  // A principal that has the platform level and: (a) nothing else, (b) a listed
  // role without any declared permission, (c) a declared permission under an
  // unlisted role, (d) a listed role holding a declared permission.
  const truth = {
    platformAlone: !hasR && !hasP,
    platformPlusRole: hasR && !hasP,
    platformPlusPermission: !hasR && hasP,
    platformPlusRolePlusPermission: true,
  };
  const satisfiedBy = Object.keys(roleGrants).filter((n) => (!hasR || roles.includes(n)) && (!hasP || perms.some((p) => roleGrants[n].has(p))));
  out.push({
    method: r.method, path: r.path, handler: r.handler, level: r.platformOnly, composition: r.composition,
    roles, permissions: perms, truth, satisfiedByCatalogRoles: satisfiedBy,
    systemAdminSatisfies: satisfiedBy.includes('System Admin'),
    unusable: satisfiedBy.length === 0,
    previouslyLevelOnly: hasR || hasP, // before REV-081 the level alone sufficed
  });
}
const summary = {
  catalog: { path: catalogPath.replace(BACKEND + '/', ''), matrix: catalog.matrix ?? null },
  platformOnlyRoutes: out.length,
  byComposition: out.reduce((a, x) => ((a[x.composition] = (a[x.composition] ?? 0) + 1), a), {}),
  declaringRoleOrPermission: out.filter((x) => x.previouslyLevelOnly).length,
  levelAloneSuffices: out.filter((x) => x.truth.platformAlone).length,
  unusable: out.filter((x) => x.unusable).map((x) => `${x.method} ${x.path}`),
  notSatisfiedBySystemAdmin: out.filter((x) => !x.systemAdminSatisfies).map((x) => `${x.method} ${x.path}`),
};
const report = { tool: 'platform-only-composition', rule: 'platform level AND listed role AND declared permission (REV-081)', summary, routes: out };
if (args.json) writeFileSync(args.json, JSON.stringify(report, null, 2) + '\n');
if (args.md) {
  const L = ['# PlatformOnly composition (REV-081)', '', `Catalog: \`${summary.catalog.path}\` (${summary.catalog.matrix}). Routes: ${out.length}. Level alone suffices: ${summary.levelAloneSuffices}. Unusable: ${summary.unusable.length}.`, '',
    '| Method | Path | Level | Roles | Permissions | Satisfied by (catalog roles) |', '|---|---|---|---|---|---|'];
  for (const x of out) L.push(`| ${x.method} | \`${x.path}\` | ${x.level} | ${x.roles.join(', ') || '—'} | ${x.permissions.join(', ') || '—'} | ${x.satisfiedByCatalogRoles.join(', ') || '**UNUSABLE**'} |`);
  writeFileSync(args.md, L.join('\n') + '\n');
}
console.log(JSON.stringify(summary, null, 2));
if (args.check && summary.unusable.length) process.exit(1);
