#!/usr/bin/env node
// Phase 7A (BD-07) — static route authorization inventory.
//
//   node scripts/security/route-authorization-inventory.mjs [--json=<file>] [--md=<file>] [--check]
//
// Parses every *.controller.ts under src/ with the TypeScript compiler API
// and lists, for each HTTP handler, the EFFECTIVE @Roles / @RequirePermission
// / @PlatformOnly metadata the RolesGuard sees (Reflector.getAllAndOverride:
// handler metadata overrides class metadata). Read-only; touches no database.
//
// Categories (the BD-07 truth table, docs/software2-improvements/71):
//   public-auth     no role, no permission (any authenticated principal, or
//                   @Public — the global guards decide)
//   roles-only      the role must be listed
//   permission-only one of the permissions must be held (effective, live)
//   role-and-permission  BOTH: a listed role AND one of the permissions
//   platform        @PlatformOnly(level): PlatformAdmin level only
//
// --check fails (exit 1) on a handler whose metadata cannot be resolved
// statically (an argument that is not a string or a constant string array),
// so the inventory is never partial.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ts = createRequire(join(BACKEND, 'package.json'))('typescript');
const HTTP = ['Get', 'Post', 'Put', 'Patch', 'Delete', 'Head', 'Options', 'All'];

function walk(d, out = []) {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (n.endsWith('.controller.ts')) out.push(p);
  }
  return out;
}

// Constants: `const X = ['a', ...Y]` / `const X = 'a'` (optionally `as const`)
// in the controller file or a relatively imported module are resolved, so a
// spread such as @Roles(...WRITE_ROLES) is listed with its actual roles.
const constCache = new Map();
function moduleConstants(file) {
  if (constCache.has(file)) return constCache.get(file);
  const table = new Map();
  constCache.set(file, table);
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return table; }
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2021, true);
  const imports = new Map();
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings)) {
      const spec = st.moduleSpecifier.text;
      if (!spec.startsWith('.')) continue;
      const target = [`${spec}.ts`, `${spec}/index.ts`].map((x) => resolve(dirname(file), x)).find((x) => { try { return statSync(x).isFile(); } catch { return false; } });
      if (!target) continue;
      for (const el of st.importClause.namedBindings.elements) imports.set(el.name.text, { target, name: (el.propertyName ?? el.name).text });
    }
  }
  const pending = [];
  const visit = (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) pending.push([n.name.text, n.initializer]);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  const lookup = (name) => {
    if (table.has(name)) return table.get(name);
    const own = pending.find(([k]) => k === name);
    if (own) { const v = evalExpr(own[1], lookup); table.set(name, v); return v; }
    const imp = imports.get(name);
    if (imp) return moduleConstants(imp.target).get(imp.name) ?? resolveIn(imp.target, imp.name);
    return undefined;
  };
  table.lookup = lookup;
  return table;
}
function resolveIn(file, name) { const t = moduleConstants(file); return t.lookup ? t.lookup(name) : undefined; }
function evalExpr(e, lookup) {
  while (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || (ts.isSatisfiesExpression?.(e))) e = e.expression;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isIdentifier(e)) return lookup(e.text);
  if (ts.isArrayLiteralExpression(e)) {
    const out = [];
    for (const el of e.elements) {
      if (ts.isSpreadElement(el)) { const v = evalExpr(el.expression, lookup); if (!Array.isArray(v)) return undefined; out.push(...v); }
      else { const v = evalExpr(el, lookup); if (typeof v !== 'string') return undefined; out.push(v); }
    }
    return out;
  }
  return undefined;
}

function decorators(node, file) {
  const ds = ts.canHaveDecorators?.(node) ? ts.getDecorators(node) ?? [] : node.decorators ?? [];
  const lookup = (n) => resolveIn(file, n);
  return ds.map((d) => {
    const e = d.expression;
    if (!ts.isCallExpression(e)) return { name: e.getText(), args: [], literal: true };
    const name = e.expression.getText();
    let literal = true;
    const args = [];
    for (const a of e.arguments) {
      const v = ts.isSpreadElement(a) ? evalExpr(a.expression, lookup) : evalExpr(a, lookup);
      if (ts.isSpreadElement(a) && Array.isArray(v)) args.push(...v);
      else if (!ts.isSpreadElement(a) && typeof v === 'string') args.push(v);
      else { literal = false; args.push(a.getText()); }
    }
    return { name, args, literal };
  });
}

const routes = [];
const problems = [];
for (const file of walk(join(BACKEND, 'src')).sort()) {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2021, true);
  const rel = relative(BACKEND, file);
  sf.forEachChild(function visit(node) {
    if (ts.isClassDeclaration(node)) {
      const cd = decorators(node, file);
      const ctrl = cd.find((d) => d.name === 'Controller');
      if (!ctrl) return;
      const base = ctrl.args[0] ?? '';
      const cls = { roles: cd.find((d) => d.name === 'Roles'), perms: cd.find((d) => d.name === 'RequirePermission'), platform: cd.find((d) => d.name === 'PlatformOnly'), pub: cd.find((d) => d.name === 'Public'),
        aggregate: cd.find((d) => d.name === 'TenantAggregateRead'), independent: cd.find((d) => d.name === 'TenantIndependent'), action: cd.find((d) => d.name === 'PlatformAction'), own: cd.find((d) => d.name === 'OwnAccount') };
      for (const m of node.members) {
        if (!ts.isMethodDeclaration(m)) continue;
        const md = decorators(m, file);
        const http = md.find((d) => HTTP.includes(d.name));
        if (!http) continue;
        const pick = (n, c) => md.find((d) => d.name === n) ?? c;
        const roles = pick('Roles', cls.roles);
        const perms = pick('RequirePermission', cls.perms);
        const platform = pick('PlatformOnly', cls.platform);
        const pub = pick('Public', cls.pub);
        // Phase 7A-RBAC (S-1): the OwnAccount policy must stand alone.
        const own = pick('OwnAccount', cls.own);
        if (own && (roles || perms || platform)) problems.push(`${rel} ${m.name.getText()}: OwnAccount combined with another requirement`);
        for (const d of [roles, perms, platform]) if (d && !d.literal) problems.push(`${rel} ${m.name.getText()}: unresolvable ${d.name}(${d.args.join(', ')})`);
        const r = roles?.args ?? [];
        const p = perms?.args ?? [];
        const category = own ? 'own-account' : platform ? 'platform'
          : r.length && p.length ? 'role-and-permission'
            : r.length ? 'roles-only'
              : p.length ? 'permission-only' : 'public-auth';
        const path = ['', base, http.args[0] ?? ''].join('/').replace(/\/+/g, '/').replace(/\/$/, '') || '/';
        // Phase 7A-RBAC (REV-079 / REV-081): where each effective condition
        // comes from (handler overrides class, as Reflector.getAllAndOverride),
        // the full composition the guard enforces, and the scope markers.
        const src = (n, c) => (md.find((d) => d.name === n) ? 'handler' : c ? 'class' : null);
        const composition = own ? 'own-account' : [platform ? `platform(${platform.args[0]})` : null, r.length ? 'role' : null, p.length ? 'permission' : null].filter(Boolean).join('+') || 'authenticated';
        routes.push({ method: http.name.toUpperCase(), path, handler: `${node.name?.getText()}.${m.name.getText()}`, file: rel, category, composition, roles: r, permissions: p, platformOnly: platform?.args[0] ?? null, public: !!pub,
          inherited: { roles: src('Roles', cls.roles), permissions: src('RequirePermission', cls.perms), platformOnly: src('PlatformOnly', cls.platform) },
          aggregateRead: !!pick('TenantAggregateRead', cls.aggregate), tenantIndependent: !!pick('TenantIndependent', cls.independent), platformAction: pick('PlatformAction', cls.action)?.args[0] ?? null, ownAccount: !!own });
      }
    }
    ts.forEachChild(node, visit);
  });
}

const count = (c) => routes.filter((x) => x.category === c).length;
const byComposition = {};
for (const x of routes) byComposition[x.composition] = (byComposition[x.composition] ?? 0) + 1;
const summary = { total: routes.length, publicAuth: count('public-auth'), rolesOnly: count('roles-only'), permissionOnly: count('permission-only'), roleAndPermission: count('role-and-permission'), platform: count('platform'), ownAccount: count('own-account'), systemAdminListedInRoles: routes.filter((x) => x.roles.includes('System Admin')).length,
  byComposition, aggregateRead: routes.filter((x) => x.aggregateRead).length, tenantIndependent: routes.filter((x) => x.tenantIndependent).length,
  inheritedFromClass: routes.filter((x) => Object.values(x.inherited).includes('class')).length, problems };
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, '').split('='); return [k, v ?? true]; }));
if (args.json) writeFileSync(args.json, JSON.stringify({ generatedFrom: 'src/**/*.controller.ts (static)', summary, routes }, null, 2) + '\n');
if (args.md) {
  const esc = (s) => String(s).replace(/\|/g, '\\|');
  const lines = ['| Method | Path | Category | Roles | Permissions | Handler |', '|---|---|---|---|---|---|'];
  for (const x of routes) lines.push(`| ${x.method} | \`${esc(x.path)}\` | ${x.category}${x.platformOnly ? ` (${x.platformOnly})` : ''}${x.public ? ' (public)' : ''} | ${esc(x.roles.join(', ')) || '—'} | ${esc(x.permissions.join(', ')) || '—'} | ${esc(x.handler)} |`);
  writeFileSync(args.md, lines.join('\n') + '\n');
}
console.log(JSON.stringify(summary, null, 2));
if (args.check && problems.length) process.exit(1);
