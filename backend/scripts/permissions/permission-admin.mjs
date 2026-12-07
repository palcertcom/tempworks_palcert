#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// permission-admin.mjs — Phase 7A-RBAC Package A (D-07 / REV-078): the
// LOCAL-ONLY operator tool for the safe permission operations of
// prisma/permissions/permission-core.cjs (doc 82).
//
//   node scripts/permissions/permission-admin.mjs <command> --url=<postgres url> --local-only [options]
//
//   report         P4 read-only reconciliation (READ ONLY transaction)  [--out=file]
//   register       P2 permission-definition registration (grants nothing)
//   fresh-install  P1 empty installation only                          --release-sha=<HEAD>
//   init-roles     P3 create absent catalog roles only                 --release-sha=<HEAD> [--role=<name> ...]
//   draft          write a change set bound to this database           --id= --approval-ref= --release-sha=<HEAD>
//                  --entry=<GRANT|REVOKE>:<role name>:<permission> ... --out=<file>
//   apply          P5 apply ONE reviewed change set atomically          --change-set=<file> --checksum=<sha256> --release-sha=<HEAD>
//
// Guards (every command): --local-only, NODE_ENV != production, loopback
// host, a disposable database name (p<N>_val_* / tw_local_*, or exactly
// --allow-db=<name> without "prod"), and the connected server must itself be
// loopback. Write commands also require --release-sha equal to the checked-out
// HEAD and unmodified permission catalog/core files. There is NO production
// mode and no override: production use needs a separate authorization
// (Phase 7B/7C); an approval reference is recorded, never trusted as one.
//
// Exit: 0 OK, 1 refused/failed (JSON on stdout), 2 usage.
// ─────────────────────────────────────────────────────────────────────────────
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEnvironmentStatic, Refusal } from '../saas/migrate/guarded-executor.mjs';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(join(BACKEND, 'package.json'));
const { Client } = require('pg');
export const core = require(join(BACKEND, 'prisma', 'permissions', 'permission-core.cjs'));

const WRITE_COMMANDS = new Set(['register', 'fresh-install', 'init-roles', 'apply']);
const COMMANDS = new Set(['report', 'register', 'fresh-install', 'init-roles', 'draft', 'apply']);
const GUARDED_FILES = ['prisma/permissions/permission-core.cjs', 'prisma/permissions/permission-catalog.json', 'src/tenants/tenant-admin-invariant.ts', 'src/tenants/tenant-admin-pg-guard.ts'];

/**
 * PD-REV082-01: the change-set administration guard — the canonical
 * last-administrator invariant (src/tenants/tenant-admin-invariant.ts),
 * evaluated on the change set's own connection and transaction. Loaded from
 * the checked-out source (ts-node, transpile only); else from the build.
 * Without it `apply` is refused (ADMINISTRATION_GUARD_REQUIRED, fail closed).
 */
let guardModule;
function administrationGuard() {
  if (guardModule !== undefined) return guardModule;
  guardModule = null;
  try {
    if (!require.extensions['.ts']) require('ts-node').register({ transpileOnly: true, project: join(BACKEND, 'tsconfig.json') });
    guardModule = require(join(BACKEND, 'src', 'tenants', 'tenant-admin-pg-guard.ts'));
  } catch {
    try { guardModule = require(join(BACKEND, 'dist', 'src', 'tenants', 'tenant-admin-pg-guard.js')); } catch { guardModule = null; }
  }
  return guardModule;
}

function checkReleaseSha(releaseSha, { skipGit = false } = {}) {
  if (!/^[0-9a-f]{40}$/.test(releaseSha ?? '')) throw new Refusal('RELEASE_SHA_REQUIRED', { note: 'pass --release-sha=<full 40-hex commit>' });
  if (skipGit) return;
  const head = spawnSync('git', ['-C', BACKEND, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (head.status !== 0) throw new Refusal('RELEASE_SHA_UNVERIFIABLE', {});
  if (head.stdout.trim() !== releaseSha) throw new Refusal('RELEASE_SHA_MISMATCH', { checkedOut: head.stdout.trim(), requested: releaseSha });
  const dirty = spawnSync('git', ['-C', BACKEND, 'status', '--porcelain', '--', ...GUARDED_FILES], { encoding: 'utf8' });
  const changed = dirty.stdout.split('\n').filter(Boolean);
  if (changed.length) throw new Refusal('PERMISSION_FILES_MODIFIED', { files: changed.map((l) => l.slice(3)) });
}
async function liveChecks(c, database) {
  const r = (await c.query(`SELECT current_database() AS db, host(inet_server_addr()) AS addr`)).rows[0];
  if (r.db !== database) throw new Refusal('CONNECTED_DATABASE_MISMATCH', { database: r.db });
  if (!(r.addr === null || ['127.0.0.1', '::1'].includes(r.addr))) throw new Refusal('NON_LOOPBACK_SERVER', {});
}

/**
 * Programmatic entry (tests). `o`: { command, url, localOnly, allowDb, env,
 * releaseSha, out, changeSet (object) | changeSetFile, checksum, id,
 * approvalRef, entries, roles, catalog, testHooks, skipGitCheck }.
 * skipGitCheck is honoured only when env.NODE_ENV === 'test' (throwaway
 * test clusters built from a working tree).
 */
export async function run(o) {
  const result = { tool: 'permission-admin', command: o.command, outcome: 'REFUSED' };
  let c;
  try {
    if (!COMMANDS.has(o.command)) throw new Refusal('UNKNOWN_COMMAND', { command: o.command });
    const env = o.env ?? process.env;
    const { database } = checkEnvironmentStatic({ url: o.url, localOnly: o.localOnly, allowDb: o.allowDb, env });
    result.database = database;
    if (WRITE_COMMANDS.has(o.command) || o.command === 'draft') checkReleaseSha(o.releaseSha, { skipGit: o.skipGitCheck === true && env.NODE_ENV === 'test' });
    c = new Client({ connectionString: o.url });
    await c.connect();
    await liveChecks(c, database);
    const catalog = o.catalog ?? core.loadCatalog();
    let r;
    switch (o.command) {
      case 'report': r = await core.reconcile(c, { catalog }); break;
      case 'register': r = await core.registerDefinitions(c, { catalog }); break;
      case 'fresh-install': r = await core.freshInstall(c, { catalog, releaseSha: o.releaseSha }); break;
      case 'init-roles': r = await core.initNewRoles(c, { catalog, roles: o.roles?.length ? o.roles : null, releaseSha: o.releaseSha }); break;
      case 'draft': {
        if (!o.entries?.length) throw new Refusal('ENTRIES_REQUIRED', {});
        r = await core.draftChangeSet(c, { id: o.id, approvalRef: o.approvalRef, releaseSha: o.releaseSha, entries: o.entries });
        break;
      }
      case 'apply': {
        const cs = o.changeSet ?? (o.changeSetFile ? JSON.parse(readFileSync(o.changeSetFile, 'utf8')) : null);
        if (!cs) throw new Refusal('CHANGE_SET_REQUIRED', { note: 'apply needs --change-set=<reviewed file> and --checksum=<sha256>' });
        const g = administrationGuard();
        r = await core.applyChangeSet(c, { changeSet: cs, checksum: o.checksum, releaseSha: o.releaseSha, testHooks: o.testHooks ?? null, administrationGuard: g ? g.guardChangeSetAdministration : null });
        break;
      }
      default: break;
    }
    Object.assign(result, { outcome: 'OK', result: r });
  } catch (e) {
    const known = e instanceof Refusal || e instanceof core.PermissionRefusal;
    result.refusal = known ? { code: e.code, detail: e.detail } : { code: 'FAILED_ROLLED_BACK', detail: { sqlstate: e.code ?? null, message: String(e.message ?? e).slice(0, 400) } };
  } finally {
    if (c) await c.end().catch(() => {});
  }
  if (o.out) writeFileSync(o.out, JSON.stringify(o.command === 'draft' && result.outcome === 'OK' ? result.result : result, null, 2) + '\n');
  return result;
}

// ── CLI ──────────────────────────────────────────────────────────────────────
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const command = argv.find((a) => !a.startsWith('--'));
  const val = (n) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const all = (n) => argv.filter((a) => a.startsWith(`--${n}=`)).map((a) => a.slice(n.length + 3));
  if (!command) { console.error('usage: permission-admin.mjs <report|register|fresh-install|init-roles|draft|apply> --url=<postgres url> --local-only [...]'); process.exit(2); }
  const entries = all('entry').map((s) => {
    const m = /^(GRANT|REVOKE):([^:]+):([a-z-]+:[a-z-]+)$/.exec(s);
    if (!m) { console.error(`bad --entry ${s} (expected GRANT|REVOKE:<role name>:<module:action>)`); process.exit(2); }
    return { operation: m[1], role: { name: m[2] }, permission: { name: m[3] } };
  });
  const r = await run({
    command, url: val('url') ?? process.env.DATABASE_URL, localOnly: argv.includes('--local-only'), allowDb: val('allow-db'), env: process.env,
    releaseSha: val('release-sha'), out: val('out'), changeSetFile: val('change-set'), checksum: val('checksum'),
    id: val('id'), approvalRef: val('approval-ref'), entries, roles: all('role'),
  });
  const printable = { ...r };
  if (r.outcome === 'OK' && command === 'report' && val('out')) printable.result = { summary: r.result.summary, written: val('out') };
  console.log(JSON.stringify(printable, null, 2));
  process.exit(r.outcome === 'OK' ? 0 : 1);
}
