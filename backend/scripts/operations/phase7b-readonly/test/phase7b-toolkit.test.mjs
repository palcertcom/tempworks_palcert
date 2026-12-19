// ─────────────────────────────────────────────────────────────────────────────
// Phase 7B operator toolkit — synthetic verification (README §10).
//
//   node --test --test-concurrency=1 scripts/operations/phase7b-readonly/test/phase7b-toolkit.test.mjs
//
// Everything runs against a THROWAWAY local PostgreSQL cluster (initdb in a
// temporary directory, 127.0.0.1 only, deleted at the end) and in-memory
// fakes. No production system, provider or bucket is contacted. Synthetic
// data only. Set PHASE7B_SAMPLE_OUT=<dir> to keep the sample sanitized bundle.
//
// Demonstrates that the toolkit:
//   T01 refuses a superuser, a direct writer, an inherited writer, a SET ROLE
//       (NOINHERIT) writer, schema CREATE, BYPASSRLS, CREATEROLE / CREATEDB,
//       pg_write_all_data, a table owner, sequence USAGE, PUBLIC write grants
//       and the declared application role — before any operational query;
//   T02 refuses an unexpected target (database, user, unconfirmed or wrong
//       fingerprint) and credential-bearing arguments / target files;
//   T03 runs the full pack read-only on a baseline database, leaves the
//       database state byte-for-byte identical, and builds a valid bundle;
//   T04 handles an older schema (absent tables / columns) with controlled
//       statuses and creates nothing;
//   T05 reports lock and statement timeouts as TIMEOUT / incomplete;
//   T06 never prints or stores the password;
//   T07 distinguishes observed results from projections (item 29);
//   T08 computes administrator availability under both semantics correctly;
//   T09 the validator rejects tampered or leaking bundles;
//   T10 storage: only metadata commands can be sent; keys never leave memory;
//   T11 provider exports are reduced without secret values;
//   T12 refuses an evidence folder inside the repository;
//   T13 the statement guard refuses every non-read-only statement;
//   T14 no application / local-only tool module is imported;
//   T15 the generated query / item documentation matches the code.
// ─────────────────────────────────────────────────────────────────────────────
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startThrowawayCluster } from '../../../release/lib/throwaway-pg.mjs';
import { readCatalog } from '../../../release/lib/catalog.mjs';
import { require, assertReadOnlySql, loadTarget, BASELINE_REVISION, Refusal } from '../lib/core.mjs';
import { computeAdministrators } from '../lib/admin.mjs';
import { evaluate } from '../lib/items.mjs';
import { validateBundle } from '../validate-bundle.mjs';
import { readOnlyS3, assessStorage } from '../assess-storage.mjs';
import { summarizeApp } from '../assess-provider.mjs';

const { Client } = require('pg');
const TK = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = resolve(TK, '../../../prisma/release/baseline');
const MANIFEST = JSON.parse(readFileSync(resolve(TK, '../../../prisma/release/release-manifest.json'), 'utf8'));
const PRE = JSON.parse(readFileSync(resolve(TK, '../../../prisma/permissions/permission-catalog.pre-rbac.json'), 'utf8'));
const pw = () => `P7b-${randomBytes(12).toString('base64url')}`;
const PASSWORDS = {};
const OUTPUTS = [];
let cl; let scratch;

// ── helpers ──────────────────────────────────────────────────────────────────
function cli(script, args, env = {}) {
  const r = spawnSync(process.execPath, [join(TK, script), ...args], { cwd: TK, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: scratch, ...env } });
  const out = `${r.stdout}${r.stderr}`;
  OUTPUTS.push(out);
  return { status: r.status, out };
}
function role(db, name, attrs, grants = '') {
  const p = pw(); PASSWORDS[name] = p;
  cl.psql(db, `CREATE ROLE ${name} LOGIN PASSWORD '${p}' ${attrs}; GRANT CONNECT ON DATABASE ${db} TO ${name}; GRANT USAGE ON SCHEMA public TO ${name}; ${grants}`);
}
function targetFile(dir, db, user, extra = {}) {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `target-${user}.json`);
  writeFileSync(f, JSON.stringify({ kind: 'tempworks-phase7b-target', version: 1, environment: 'synthetic', host: '127.0.0.1', port: cl.port, database: db, user, sslmode: 'disable', statementTimeoutMs: 10000, expected: { database: db, user }, ...extra, expected: { database: db, user, ...(extra.expected ?? {}) } }));
  return f;
}
/** identify → confirm → assess, like the launcher. */
function assess(db, user, { out = mkdtempSync(join(scratch, 'ev-')), extra = {}, only = null, confirm = 'auto' } = {}) {
  const t = targetFile(join(scratch, 'targets'), db, user, extra);
  const env = { PHASE7B_PGPASSWORD: PASSWORDS[user] };
  const id = cli('assess-db.mjs', ['identify', `--target=${t}`, `--out=${out}`], env);
  const fp = (id.out.match(/fingerprint: ([0-9a-f]{16})/) ?? [])[1];
  const conf = confirm === 'auto' ? fp : confirm;
  const a = cli('assess-db.mjs', ['assess', `--target=${t}`, `--out=${out}`, ...(only ? [`--only=${only}`] : [])], { ...env, ...(conf ? { PHASE7B_CONFIRM_FINGERPRINT: conf } : {}) });
  const part = existsSync(join(out, 'parts', 'db.json')) ? JSON.parse(readFileSync(join(out, 'parts', 'db.json'), 'utf8')) : null;
  return { id, a, out, fp, part };
}
async function stateHash(db) {
  const c = new Client({ connectionString: cl.url(db) }); await c.connect();
  try {
    const h = createHash('sha256');
    h.update(JSON.stringify(await readCatalog(c, { exclude: [] })));
    const tables = (await c.query(`SELECT quote_ident(relname) AS t FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p') ORDER BY 1`)).rows;
    for (const { t } of tables) h.update(t + (await c.query(`SELECT md5(COALESCE(string_agg(md5(x::text), ',' ORDER BY md5(x::text)), '')) AS h FROM public.${t} x`)).rows[0].h);
    for (const sql of [`SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles ORDER BY 1`, `SELECT setdatabase, setrole, setconfig::text FROM pg_db_role_setting ORDER BY 1, 2`,
      `SELECT nspname, nspacl::text FROM pg_namespace ORDER BY 1`, `SELECT datname, datacl::text FROM pg_database ORDER BY 1`, `SELECT relname, relacl::text, relowner FROM pg_class WHERE relnamespace = 'public'::regnamespace ORDER BY 1`]) h.update(JSON.stringify((await c.query(sql)).rows));
    return h.digest('hex');
  } finally { await c.end(); }
}
const refusalCodes = (part) => [...new Set((part?.preflight?.refusals ?? []).map((r) => r.code))];
function allFiles(dir) { const o = []; for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) o.push(...allFiles(p)); else o.push(p); } return o; }

// ── fixture ──────────────────────────────────────────────────────────────────
function seedSql() {
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const L = [];
  L.push(`INSERT INTO tenants (id, name, slug, status, "updatedAt") VALUES ('syn-t1','Synthetic One','syn-one','ACTIVE',now()),('syn-t2','Synthetic Two','syn-two','ACTIVE',now()),('syn-t3','Synthetic Three','syn-three','ACTIVE',now()),('syn-t4','Synthetic Four','syn-four','SUSPENDED',now())`);
  L.push(`INSERT INTO agencies (id, name, "contactPerson", country, email, phone, "tenantId", "updatedAt") VALUES
    ('syn-a1','Agency One','Contact','XX','a1@synthetic.invalid','000','syn-t1',now()),('syn-a2','Agency Two','Contact','XX','a2@synthetic.invalid','000','syn-t2',now()),
    ('syn-a3','Agency Three','Contact','XX','a3@synthetic.invalid','000','syn-t3',now()),('syn-a0','Legacy Agency','Contact','XX','a0@synthetic.invalid','000',NULL,now())`);
  // The reference data already seeds a few permissions (random UUID ids): insert the rest, refer to all by name.
  PRE.permissions.forEach((p, i) => L.push(`INSERT INTO permissions (id, name, module, action) VALUES (${q(`syn-p${i}`)}, ${q(p.name)}, ${q(p.module)}, ${q(p.action)}) ON CONFLICT (name) DO NOTHING`));
  const pid = { get: (n) => `(SELECT id FROM permissions WHERE name = ${q(n)})` };
  const rid = (n) => `syn-r-${n.toLowerCase().replace(/\s+/g, '-')}`;
  for (const r of PRE.roles) {
    L.push(`INSERT INTO roles (id, name, "isSystem", "updatedAt") VALUES (${q(rid(r.name))}, ${q(r.name)}, true, now())`);
    for (const n of r.permissions) {
      if (r.name === 'HR Manager' && n === 'employees:export') continue; // a revoked default (item 25)
      L.push(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES (${q(rid(r.name))}, ${pid.get(n)})`);
    }
  }
  L.push(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES (${q(rid('Read Only'))}, ${pid.get('finance:create')})`); // a custom grant (item 24)
  L.push(`INSERT INTO roles (id, name, "isSystem", "updatedAt") VALUES ('syn-r-custom','Synthetic Custom Role',false,now())`);
  L.push(`INSERT INTO role_permissions ("roleId", "permissionId") VALUES ('syn-r-custom', ${pid.get('employees:read')})`);
  // Users (synthetic): see the administrator expectations in T03.
  const U = [['syn-u1', 'System Admin', 'syn-a1', 'ACTIVE', null], ['syn-u2', 'System Admin', 'syn-a2', 'ACTIVE', null], ['syn-u3', 'HR Manager', 'syn-a1', 'ACTIVE', null],
    ['syn-u4', 'System Admin', 'syn-a3', 'ACTIVE', null], ['syn-u5', 'System Admin', 'syn-a2', 'INACTIVE', null], ['syn-u7', 'System Admin', 'syn-a2', 'ACTIVE', 'now()'],
    ['syn-u8', 'Agency User', 'syn-a0', 'ACTIVE', null], ['syn-u9', 'Read Only', 'syn-a0', 'ACTIVE', null]];
  for (const [id, r, a, s, del] of U) L.push(`INSERT INTO users (id, email, "firstName", "lastName", "passwordHash", "roleId", "agencyId", status, "deletedAt", "updatedAt") VALUES (${q(id)}, ${q(`${id}@synthetic.invalid`)}, 'Syn', 'User', 'not-a-hash', ${q(rid(r))}, ${q(a)}, ${q(s)}, ${del ?? 'NULL'}, now())`);
  L.push(`INSERT INTO tenant_memberships (id, "tenantId", "userId", status, "updatedAt") VALUES ('syn-m1','syn-t1','syn-u2','ACTIVE',now()),('syn-m2','syn-t2','syn-u3','ACTIVE',now()),('syn-m3','syn-t3','syn-u4','SUSPENDED',now())`);
  L.push(`INSERT INTO membership_roles ("membershipId", "roleId") VALUES ('syn-m1', ${q(rid('HR Manager'))}), ('syn-m2', ${q(rid('System Admin'))})`);
  L.push(`INSERT INTO agency_permission_overrides (id, "agencyId", permission, allow, "updatedAt") VALUES ('syn-o1','syn-a1','tenants:manage-members',true,now())`);
  L.push(`INSERT INTO platform_admins (id, "userId", level) VALUES ('syn-pa1','syn-u9','SUPER')`);
  L.push(`INSERT INTO attendance_locked_periods (id, year, month) VALUES ('syn-l1', 2024, 1)`); // legacy global lock (item 13)
  L.push(`INSERT INTO attendance_locked_periods (id, "tenantId", year, month) VALUES ('syn-l2','syn-t1', 2024, 2)`);
  L.push(`INSERT INTO system_settings (id, key, value, category, "updatedAt") VALUES ('syn-s1','notifications.documentDigestDeferredUntil', ${q(new Date(Date.now() + 86400000).toISOString())}, 'notifications', now())`);
  L.push(`INSERT INTO system_backups (id, "fileName", "filePath", status, "completedAt", "createdAt", "fileSize", checksum, "verifyResult", "verifiedAt", kind) VALUES ('syn-b1','synthetic.dump','synthetic/synthetic.dump','COMPLETED', now() - interval '2 hours', now() - interval '2 hours', 1048576, 'synthetic-checksum', 'VERIFIED', now() - interval '1 hour', 'FULL')`);
  L.push(`INSERT INTO document_types (id, name, category, "updatedAt") VALUES ('syn-dt1','Passport','IDENTITY',now())`);
  L.push(`INSERT INTO job_types (id, name, "requiredDocuments", "updatedAt") VALUES ('syn-jt1','Synthetic Job', ARRAY['Passport','Synthetic Unknown Letter'], now())`);
  L.push(`CREATE TABLE public._prisma_migrations (id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count integer NOT NULL DEFAULT 0)`);
  MANIFEST.historical.forEach((m, i) => L.push(`INSERT INTO public._prisma_migrations (id, checksum, finished_at, migration_name, started_at, applied_steps_count) VALUES ('syn-h${i}', ${q(m.checksum)}, now(), ${q(m.name)}, now() - interval '${100 - i} days', 1)`));
  return L.join(';\n') + ';\n';
}

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'p7b-toolkit-'));
  cl = await startThrowawayCluster('p7b-toolkit');
  // tw_full: the original-import baseline + reference data + synthetic seed, owned by an application role.
  cl.psql('postgres', `CREATE ROLE tw_app LOGIN PASSWORD '${(PASSWORDS.tw_app = pw())}' CREATEDB`); cl.psql('postgres', 'CREATE DATABASE tw_full');
  for (const f of ['original-import-baseline.sql', 'original-import-reference-data.sql']) { const r = cl.psqlFile('tw_full', join(BASE, f)); assert.equal(r.status, 0, r.err); }
  writeFileSync(join(scratch, 'seed.sql'), seedSql());
  { const r = cl.psqlFile('tw_full', join(scratch, 'seed.sql'), { single: true }); assert.equal(r.status, 0, r.err); }
  cl.psql('tw_full', `DO $$ DECLARE r record; BEGIN
      FOR r IN SELECT c.relname, c.relkind FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','S','v') LOOP
        EXECUTE format('ALTER %s public.%I OWNER TO tw_app', CASE r.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' ELSE 'TABLE' END, r.relname);
      END LOOP; END $$; GRANT CONNECT ON DATABASE tw_full TO tw_app; GRANT USAGE ON SCHEMA public TO tw_app`);
  role('tw_full', 'ro_full', 'NOSUPERUSER NOCREATEDB NOCREATEROLE', 'GRANT SELECT ON ALL TABLES IN SCHEMA public TO ro_full; ALTER ROLE ro_full SET default_transaction_read_only = on;');
  role('tw_full', 'ro_full_insert', '', 'GRANT SELECT ON ALL TABLES IN SCHEMA public TO ro_full_insert; GRANT INSERT ON public.audit_logs TO ro_full_insert;');

  // tw_priv: a small database for the privilege matrix.
  cl.psql('postgres', 'CREATE DATABASE tw_priv');
  cl.psql('tw_priv', `CREATE TABLE public.a (id int PRIMARY KEY, v text); CREATE TABLE public.b (id int); CREATE SEQUENCE public.s;
    CREATE ROLE grp_writer NOLOGIN; GRANT UPDATE ON public.a TO grp_writer; CREATE ROLE grp_deleter NOLOGIN; GRANT DELETE ON public.b TO grp_deleter;`);
  const sel = (r) => `GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${r};`;
  role('tw_priv', 'ro_ok', '', sel('ro_ok'));
  role('tw_priv', 'ro_super', 'SUPERUSER');
  role('tw_priv', 'ro_insert', '', `${sel('ro_insert')} GRANT INSERT ON public.a TO ro_insert;`);
  role('tw_priv', 'ro_colupdate', '', `${sel('ro_colupdate')} GRANT UPDATE (v) ON public.a TO ro_colupdate;`);
  role('tw_priv', 'ro_inherit', 'INHERIT', `${sel('ro_inherit')} GRANT grp_writer TO ro_inherit;`);
  role('tw_priv', 'ro_noinherit', 'NOINHERIT', `${sel('ro_noinherit')} GRANT grp_deleter TO ro_noinherit;`);
  role('tw_priv', 'ro_schema', '', `${sel('ro_schema')} GRANT CREATE ON SCHEMA public TO ro_schema;`);
  role('tw_priv', 'ro_bypass', 'BYPASSRLS', sel('ro_bypass'));
  role('tw_priv', 'ro_createrole', 'CREATEROLE', sel('ro_createrole'));
  role('tw_priv', 'ro_createdb', 'CREATEDB', sel('ro_createdb'));
  role('tw_priv', 'ro_writeall', '', `${sel('ro_writeall')} GRANT pg_write_all_data TO ro_writeall;`);
  role('tw_priv', 'ro_owner', '', `${sel('ro_owner')} ALTER TABLE public.b OWNER TO ro_owner;`);
  role('tw_priv', 'ro_seq', '', `${sel('ro_seq')} GRANT USAGE ON SEQUENCE public.s TO ro_seq;`);
  // tw_pub: PUBLIC holds a write privilege → every role inherits it.
  cl.psql('postgres', 'CREATE DATABASE tw_pub');
  cl.psql('tw_pub', 'CREATE TABLE public.p (id int); GRANT INSERT ON public.p TO PUBLIC;');
  role('tw_pub', 'ro_pub', '', 'GRANT SELECT ON public.p TO ro_pub;');
  // tw_old: an older / partial schema (absent tables and columns).
  cl.psql('postgres', 'CREATE DATABASE tw_old');
  cl.psql('tw_old', `CREATE TABLE public.users (id text PRIMARY KEY, email text, "agencyId" text, "roleId" text, status text, "deletedAt" timestamp);
    CREATE TABLE public.agencies (id text PRIMARY KEY, name text); CREATE TABLE public.roles (id text PRIMARY KEY, name text);
    CREATE TABLE public.permissions (id text PRIMARY KEY, name text); CREATE TABLE public.role_permissions ("roleId" text, "permissionId" text);
    INSERT INTO public.users VALUES ('old-u1', 'old@synthetic.invalid', 'old-a1', 'old-r1', 'ACTIVE', NULL); INSERT INTO public.agencies VALUES ('old-a1', 'Old Agency');`);
  role('tw_old', 'ro_old', '', 'GRANT SELECT ON ALL TABLES IN SCHEMA public TO ro_old;');
});

after(() => {
  // T06 (final part): no password ever appeared in any CLI output.
  const all = OUTPUTS.join('\n');
  for (const [k, v] of Object.entries(PASSWORDS)) assert.ok(!all.includes(v), `password of ${k} printed`);
  assert.ok(!all.includes(cl.password), 'superuser password printed');
  cl?.stop();
  rmSync(scratch, { recursive: true, force: true });
});

// ── T01 privilege refusals ───────────────────────────────────────────────────
test('T01 effective-privilege preflight refuses every write-capable or administrative role before any operational query', async () => {
  const before = await stateHash('tw_priv');
  const cases = [
    ['ro_super', 'ROLE_SUPERUSER'], ['ro_insert', 'TABLE_WRITE_PRIVILEGE'], ['ro_colupdate', 'TABLE_WRITE_PRIVILEGE'], ['ro_inherit', 'TABLE_WRITE_PRIVILEGE'],
    ['ro_noinherit', 'TABLE_WRITE_PRIVILEGE'], ['ro_schema', 'SCHEMA_CREATE'], ['ro_bypass', 'ROLE_BYPASSRLS'], ['ro_createrole', 'ROLE_CREATEROLE'],
    ['ro_createdb', 'ROLE_CREATEDB'], ['ro_writeall', 'PREDEFINED_ROLE_NOT_READ_ONLY'], ['ro_owner', 'RELATION_OWNER'], ['ro_seq', 'SEQUENCE_WRITE_PRIVILEGE'],
  ];
  for (const [user, code] of cases) {
    const r = assess('tw_priv', user);
    assert.equal(r.a.status, 3, `${user}: exit ${r.a.status}\n${r.a.out}`);
    assert.match(r.a.out, /preflight: REFUSED/, user);
    assert.ok(refusalCodes(r.part).includes(code), `${user}: expected ${code}, got ${refusalCodes(r.part)}`);
    assert.equal(r.part.refused, true); assert.deepEqual(r.part.queries, {}, `${user}: no operational query may run`);
  }
  // Inherited vs SET ROLE paths are attributed to the group role.
  const inh = assess('tw_priv', 'ro_inherit').part.preflight.refusals.find((x) => x.code === 'TABLE_WRITE_PRIVILEGE');
  assert.ok(inh.role.startsWith('dbrole-'), 'group role pseudonymized');
  const pub = assess('tw_pub', 'ro_pub');
  assert.equal(pub.a.status, 3); const tw = pub.part.preflight.refusals.find((x) => x.code === 'TABLE_WRITE_PRIVILEGE');
  assert.ok(tw && tw.viaPublic >= 1, 'PUBLIC write grant detected and attributed');
  const app = assess('tw_full', 'tw_app', { extra: { applicationRoles: ['tw_app'] } });
  assert.equal(app.a.status, 3); assert.ok(refusalCodes(app.part).includes('APPLICATION_ROLE_NOT_ALLOWED')); assert.ok(refusalCodes(app.part).includes('RELATION_OWNER'));
  const ins = assess('tw_full', 'ro_full_insert'); assert.equal(ins.a.status, 3); assert.ok(refusalCodes(ins.part).includes('TABLE_WRITE_PRIVILEGE'));
  const ok = assess('tw_priv', 'ro_ok');
  assert.match(ok.a.out, /preflight: ACCEPTED/); assert.notEqual(ok.a.status, 3);
  assert.equal(await stateHash('tw_priv'), before, 'tw_priv unchanged');
});

// ── T02 target confirmation and credential handling ──────────────────────────
test('T02 refuses an unexpected target, an unconfirmed or wrong fingerprint and credential-bearing input', () => {
  const wrongDb = assess('tw_priv', 'ro_ok', { extra: { expected: { database: 'tw_other' } } });
  assert.equal(wrongDb.id.status, 3); assert.match(wrongDb.id.out, /TARGET_MISMATCH/);
  const wrongUser = assess('tw_priv', 'ro_ok', { extra: { expected: { user: 'someone_else' } } });
  assert.match(wrongUser.id.out, /TARGET_MISMATCH/);
  const noConfirm = assess('tw_priv', 'ro_ok', { confirm: null });
  assert.equal(noConfirm.a.status, 3); assert.match(noConfirm.a.out, /TARGET_NOT_CONFIRMED/); assert.equal(noConfirm.part, null, 'nothing assessed');
  const badConfirm = assess('tw_priv', 'ro_ok', { confirm: '0000000000000000' });
  assert.equal(badConfirm.a.status, 3); assert.match(badConfirm.a.out, /TARGET_FINGERPRINT_NOT_CONFIRMED/);
  const pinned = assess('tw_priv', 'ro_ok', { extra: { expected: { fingerprint: 'ffffffffffffffff' } } });
  assert.match(pinned.id.out, /TARGET_MISMATCH/);
  const t = targetFile(join(scratch, 'targets'), 'tw_priv', 'ro_ok');
  const arg = cli('assess-db.mjs', ['assess', `--target=${t}`, `--out=${join(scratch, 'x')}`, '--password=abc']);
  assert.equal(arg.status, 3); assert.match(arg.out, /CREDENTIAL_ARGUMENT_REFUSED/);
  for (const bad of [{ password: 'x' }, { connectionString: 'x' }, { host: 'postgres://u:p@h/db' }]) {
    const f = join(scratch, 'bad-target.json');
    writeFileSync(f, JSON.stringify({ kind: 'tempworks-phase7b-target', version: 1, environment: 'synthetic', host: '127.0.0.1', port: 1, database: 'd', user: 'u', sslmode: 'disable', expected: { database: 'd', user: 'u' }, ...bad }));
    assert.throws(() => loadTarget(f), (e) => e instanceof Refusal && /CREDENTIAL_FIELD|CONNECTION_STRING/.test(e.code));
  }
  const mk = (o) => { const f = join(scratch, 'tt.json'); writeFileSync(f, JSON.stringify({ kind: 'tempworks-phase7b-target', version: 1, host: '127.0.0.1', port: 1, database: 'd', user: 'u', expected: { database: 'd', user: 'u' }, ...o })); return f; };
  assert.throws(() => loadTarget(mk({ environment: 'production', sslmode: 'disable' })), /TLS_REQUIRED/);
  assert.throws(() => loadTarget(mk({ environment: 'production', sslmode: 'require' })), /PRODUCTION_TARGET_ON_LOOPBACK/);
  assert.throws(() => loadTarget(mk({ environment: 'synthetic', sslmode: 'require', host: 'db.example.invalid' })), /SYNTHETIC_TARGET_NOT_LOOPBACK/);
  assert.throws(() => loadTarget(mk({ environment: 'synthetic', sslmode: 'disable', statementTimeoutMs: 600000 })), /TIMEOUT_OUT_OF_RANGE/);
});

// ── T03 full read-only run, state preserved, sample bundle ───────────────────
test('T03 full pack on the baseline database: read-only, state preserved, correct sanitized results, valid bundle', async () => {
  const before = await stateHash('tw_full');
  const r = assess('tw_full', 'ro_full', { extra: { applicationRoles: ['tw_app'] } });
  assert.equal(r.a.status, 0, r.a.out);
  assert.match(r.a.out, /assess: COMPLETE — 16\/16/);
  assert.equal(await stateHash('tw_full'), before, 'database state (catalog, data, roles, ACLs) unchanged');
  const q = r.part.queries;
  assert.equal(q['Q-03'].out.matchesBaseline, true, JSON.stringify(q['Q-03'].out.baselineDifferencePaths));
  assert.equal(q['Q-03'].out.releaseReadiness.ready, false, 'baseline is not release-ready (expected before the upgrade)');
  assert.ok(q['Q-04'].out.historical.every((h) => h.finished && h.checksumMatch), 'H1 – H13 finished with approved checksums');
  assert.ok(q['Q-04'].out.release.every((x) => !x.present));
  assert.equal(q['Q-10'].out.users.unlinked.count, 1); assert.equal(q['Q-10'].out.users.platformOnly.count, 1); assert.equal(q['Q-10'].out.agenciesWithoutTenant.count, 1);
  assert.equal(q['Q-13'].out.kinds.LEGACY_GLOBAL, 1);
  assert.equal(q['Q-17'].out.summary.UNRESOLVED, 1); assert.equal(q['Q-17'].out.summary.RESOLVED, 1);
  assert.deepEqual(q['Q-18'].out, { present: true, rows: 1, valid: true, pending: true });
  assert.equal(q['Q-27'].out.membershipPermissionOverrides.interpretation, 'COUNTED_ONLY_INACTIVE_REV080');
  const pre = q['Q-11'].out.preRbacDefaults;
  assert.deepEqual(pre.roles.find((x) => x.name === 'HR Manager').missingDefaults.unknownHistory, ['employees:export']);
  assert.deepEqual(pre.roles.find((x) => x.name === 'Read Only').extraGrants.unknownOrigin, ['finance:create']);
  assert.equal(pre.customRoles.length, 1); assert.match(pre.customRoles[0].role, /^role-[0-9a-f]{10}$/);
  // Item 29 expectations (see seedSql): current T1=2, T2=1, T3=1; at cutover T1=1 (agency allow); after CS-T1 T1=1, T2=2, T3=0.
  const adm = q['Q-29'].out;
  assert.equal(adm.activeTenants, 3); assert.equal(adm.activeSuperPlatformAdmins, 1); assert.equal(adm.systemAdminRoleHoldsCapability, false);
  const sorted = (k) => adm.perTenant.map((t) => t[k]).sort().join(',');
  assert.equal(sorted('current'), '1,1,2'); assert.equal(sorted('atCutover'), '0,0,1'); assert.equal(sorted('afterCsT1'), '0,1,2');
  assert.equal(adm.semantics.current.basis, 'OBSERVED_DATA_BASELINE_RULE'); assert.equal(adm.semantics.atCutover.basis, 'PROJECTION');
  // Sanitized part: no raw identifiers, e-mails or synthetic ids.
  const partText = readFileSync(join(r.out, 'parts', 'db.json'), 'utf8');
  assert.ok(!/syn-[a-z]\d|syn-r-|@synthetic\.invalid|tw_full|ro_full|tw_app/.test(partText), 'no raw ids / names in the sanitized part');
  T03.out = r.out;
});
const T03 = {};

// ── T07 / sample bundle: provider + storage + operator input → validated bundle ─
test('T07 bundle: observed vs projected results, determination stays BLOCKED for synthetic evidence; sample bundle valid', async () => {
  const out = T03.out; assert.ok(out, 'T03 ran');
  const pdir = join(out, 'raw', 'provider'); mkdirSync(pdir, { recursive: true });
  const plaintext = `synthetic-plaintext-${randomBytes(6).toString('hex')}`;
  writeFileSync(join(pdir, 'app.json'), JSON.stringify([{ region: { slug: 'syn' }, spec: { envs: [{ key: 'NODE_ENV', value: 'production', type: 'GENERAL' }, { key: 'JWT_SECRET', value: 'EV[1:syntheticencrypted]', type: 'SECRET' }, { key: 'JWT_REFRESH_SECRET', value: 'EV[1:x]', type: 'SECRET' }, { key: 'JWT_REFRESH_DIGEST_SECRET', value: 'EV[1:y]', type: 'SECRET' }, { key: 'FINANCE_PREVIEW_SECRET', value: plaintext, type: 'GENERAL' }, { key: 'UPLOAD_STORAGE_DRIVER', value: 's3', type: 'GENERAL' }, { key: 'DO_SPACES_ACCESS_KEY', value: 'EV[1:z]', type: 'SECRET' }, { key: 'DATABASE_URL', value: 'EV[1:w]', type: 'SECRET' }, { key: 'STORAGE_LEGACY_PUBLIC_URLS', value: 'a,b', type: 'GENERAL' }, { key: 'BACKUP_ENGINE', value: 'pg_dump', type: 'GENERAL' }, { key: 'RESEND_API_KEY', value: 'EV[1:v]', type: 'SECRET' }, { key: 'TENANT_LOGIN_REQUIRED', value: 'true', type: 'GENERAL' }],
    services: [{ name: 'api', instance_count: 2, envs: [] }], static_sites: [{ name: 'web', envs: [{ key: 'VITE_API_URL', value: '/api', type: 'GENERAL' }] }] }, active_deployment: { phase: 'ACTIVE', created_at: new Date().toISOString(), services: [{ name: 'api', source_commit_hash: BASELINE_REVISION }] } }]));
  writeFileSync(join(pdir, 'deployments.json'), JSON.stringify([{ phase: 'ACTIVE', created_at: new Date().toISOString() }, { phase: 'SUPERSEDED', created_at: '2026-01-01T00:00:00Z' }]));
  writeFileSync(join(pdir, 'databases.txt'), 'syn-db-id   syn-db   pg   16   1   syn   online   db-s-1vcpu-1gb\n');
  writeFileSync(join(pdir, 'db-backups.json'), JSON.stringify([{ created_at: new Date(Date.now() - 5 * 36e5).toISOString(), size_gigabytes: 0.1 }]));
  writeFileSync(join(pdir, 'cdn.json'), JSON.stringify([{ origin: 'syn-bucket.syn.digitaloceanspaces.com', endpoint: 'syn-bucket.syn.cdn.digitaloceanspaces.com', ttl: 3600 }]));
  const pv = cli('assess-provider.mjs', [`--out=${out}`, '--bucket=syn-bucket', '--environment=synthetic']);
  assert.equal(pv.status, 0, pv.out);
  // Storage part from the in-memory fake (no network).
  const { s3 } = fakeS3();
  const st = await assessStorage(readOnlyS3(s3), { bucket: 'syn-bucket', backupBucket: 'syn-bucket', backupPrefix: 'backups/' });
  writeFileSync(join(out, 'parts', 'storage.json'), JSON.stringify({ kind: 'tempworks-phase7b-part', part: 'storage', evidenceClass: 'SYNTHETIC_LOCAL', provider: 'synthetic-fake', complete: true, ...st }));
  writeFileSync(join(out, 'operator-input.json'), JSON.stringify({ kind: 'tempworks-phase7b-operator-input', version: 1, attestedBy: 'synthetic test', attestedAt: '2026-12-07', deployedRevision: { sha: BASELINE_REVISION, method: 'synthetic' }, provider: { name: 'synthetic', confirmed: true },
    config: { C02_secretsDistinctAndLongEnough: true, C04_decided: true, C05_decided: true, C06_decided: true }, topology: { T01_proxyChain: 'synthetic ingress', T02_trustProxy: 'none', T03_instances: 2, T04_sharedThrottleStore: false },
    explicitGrantPlan: { 'finance:bulk-create': { decided: true, holders: ['Finance'] } }, grantIntentDecisions: { recorded: false }, backups: { maxAgeHours: 48 }, cdn: { formerlyPublicObjectsMayBeCached: true } }));
  const b = cli('build-bundle.mjs', [`--out=${out}`]); assert.equal(b.status, 0, b.out);
  assert.match(b.out, /determination \(proposal\): PHASE_7B_BLOCKED/);
  const items = JSON.parse(readFileSync(join(out, 'sanitized', 'items.json'), 'utf8')).items;
  const st_ = Object.fromEntries(items.map((i) => [i.item, i]));
  assert.equal(st_[1].status, 'VERIFIED'); assert.equal(st_[1].facts.matches, 'BASELINE');
  assert.equal(st_[29].status, 'VERIFIED', 'current semantics observed: every active tenant has an administrator');
  assert.deepEqual(st_[29].basis, ['OBSERVED', 'PROJECTION']);
  assert.ok(st_[29].reasons.some((x) => /PROJECTION, not a verification/.test(x)));
  assert.equal(st_[8].status, 'FINDING', 'a secret stored as a plain GENERAL variable is a finding');
  assert.equal(st_[9].status, 'FINDING'); assert.equal(st_[13].status, 'FINDING'); assert.equal(st_[17].status, 'FINDING');
  assert.equal(st_[19].status, 'FINDING'); assert.equal(st_[20].status, 'VERIFIED'); assert.equal(st_[21].status, 'FINDING');
  assert.equal(st_[22].status, 'VERIFIED'); assert.equal(st_[22].restorePart, 'DEFERRED_BY_AUTHORIZATION');
  assert.equal(st_[24].status, 'FINDING'); assert.equal(st_[25].status, 'FINDING'); assert.equal(st_[26].status, 'BLOCKED');
  assert.equal(st_[12].status, 'VERIFIED'); assert.equal(st_[31].status, 'BLOCKED'); assert.equal(st_[33].status, 'NOT_EXECUTED'); assert.equal(st_[36].status, 'DEFERRED_BY_AUTHORIZATION');
  for (const n of [2, 3, 4, 5, 6, 34, 35]) assert.equal(st_[n].status, 'VERIFIED', `item ${n}`);
  assert.equal(st_[7].status, 'FINDING', 'application role with CREATEDB');
  const v = cli('validate-bundle.mjs', [`--bundle=${join(out, 'sanitized')}`, '--probe-env=P1,P2,P3'], { P1: PASSWORDS.ro_full, P2: plaintext, P3: cl.password });
  assert.equal(v.status, 0, v.out);
  // Without the deployed revision, item 29 can only be an APPROXIMATION → BLOCKED.
  const noRev = evaluate({ db: JSON.parse(readFileSync(join(out, 'parts', 'db.json'), 'utf8')), provider: null, storage: null, input: null });
  const i29 = noRev.find((i) => i.item === 29);
  assert.equal(i29.status, 'BLOCKED'); assert.deepEqual(i29.basis, ['APPROXIMATION', 'PROJECTION']);
  // T06: the raw area (operator-only) also never holds a password; the bundle has no raw id.
  for (const f of allFiles(out)) { const t = readFileSync(f, 'utf8'); for (const [k, p] of Object.entries(PASSWORDS)) assert.ok(!t.includes(p), `${k} password in ${f}`); assert.ok(!t.includes(cl.password)); }
  for (const f of allFiles(join(out, 'sanitized'))) { const t = readFileSync(f, 'utf8'); assert.ok(!/syn-[a-z]\d|syn-r-|@synthetic\.invalid|documents\/|synthetic-plaintext-/.test(t) && !t.includes(plaintext), `raw identifier or secret value in ${f}`); }
  if (process.env.PHASE7B_SAMPLE_OUT) { rmSync(process.env.PHASE7B_SAMPLE_OUT, { recursive: true, force: true }); cpSync(join(out, 'sanitized'), process.env.PHASE7B_SAMPLE_OUT, { recursive: true }); }
  T03.bundle = join(out, 'sanitized');
});

// ── T04 older schema ─────────────────────────────────────────────────────────
test('T04 older schema: absent tables / columns give controlled statuses; nothing is created', async () => {
  const before = await stateHash('tw_old');
  const r = assess('tw_old', 'ro_old');
  assert.equal(r.a.status, 2, r.a.out); assert.match(r.a.out, /INCOMPLETE/);
  const q = r.part.queries;
  for (const id of ['Q-04', 'Q-10', 'Q-13', 'Q-29']) assert.equal(q[id].status, 'ABSENT_OBJECT', id);
  assert.ok(q['Q-10'].out.missing.includes('agencies.tenantId'));
  assert.equal(q['Q-02'].status, 'OK');
  assert.equal(await stateHash('tw_old'), before, 'no object created, nothing written');
  const items = evaluate({ db: r.part, provider: null, storage: null, input: null });
  const i10 = items.find((i) => i.item === 10);
  assert.equal(i10.status, 'BLOCKED'); assert.match(i10.reasons[0], /ABSENT_OBJECT \(absent: .*agencies\.tenantId/);
});

// ── T05 timeouts ─────────────────────────────────────────────────────────────
test('T05 lock and statement timeouts are reported as TIMEOUT and the run as incomplete', async () => {
  const holder = new Client({ connectionString: cl.url('tw_full') }); await holder.connect();
  await holder.query('BEGIN'); await holder.query('LOCK TABLE public.attendance_locked_periods IN ACCESS EXCLUSIVE MODE');
  try {
    const lock = assess('tw_full', 'ro_full', { only: 'Q-13' });
    assert.equal(lock.a.status, 2, lock.a.out);
    const q13 = lock.part.queries['Q-13'];
    assert.equal(q13.status, 'TIMEOUT'); assert.ok(q13.parts.some((p) => p.cause === 'lock_timeout'));
    assert.equal(lock.part.complete, false); assert.ok(lock.part.skipped.includes('Q-02'));
    const stmt = assess('tw_full', 'ro_full', { only: 'Q-13', extra: { statementTimeoutMs: 500 } });
    assert.ok(stmt.part.queries['Q-13'].parts.some((p) => p.cause === 'statement_timeout'), JSON.stringify(stmt.part.queries['Q-13']));
    const b = cli('build-bundle.mjs', [`--out=${lock.out}`]); assert.equal(b.status, 0);
    const items = JSON.parse(readFileSync(join(lock.out, 'sanitized', 'items.json'), 'utf8')).items;
    assert.equal(items.find((i) => i.item === 13).status, 'BLOCKED'); assert.match(items.find((i) => i.item === 13).reasons[0], /TIMEOUT/);
    assert.equal(items.find((i) => i.item === 2).status, 'BLOCKED', 'skipped query → item not observed');
    const run = JSON.parse(readFileSync(join(lock.out, 'sanitized', 'run.json'), 'utf8'));
    assert.equal(run.parts.db.complete, false);
  } finally { await holder.query('ROLLBACK'); await holder.end(); }
});

// ── T08 administrator computation ────────────────────────────────────────────
test('T08 administrator availability: membership precedence, home fallback, overrides, both semantics', () => {
  const roles = [{ id: 'sa', name: 'System Admin', deleted: false }, { id: 'hr', name: 'HR Manager', deleted: false }, { id: 'sa_old', name: 'System Admin', deleted: true }];
  const tenants = [{ id: 'T1', status: 'ACTIVE' }, { id: 'T2', status: 'ACTIVE' }, { id: 'T3', status: 'SUSPENDED' }];
  const base = { tenants, roles, capabilityRoleIds: ['sa'] };
  const run = (users, memberships = [], membershipRoles = [], agencyOverrides = [], cap = ['sa']) => computeAdministrators({ ...base, users, memberships, membershipRoles, agencyOverrides, capabilityRoleIds: cap });
  const u = (id, roleId, home, extra = {}) => ({ id, status: 'ACTIVE', roleId, agencyId: `ag-${home}`, homeTenantId: home, ...extra });
  const per = (r) => Object.fromEntries(r.perTenant.map((t) => [t.tenantId, [t.current, t.atCutover, t.afterCsT1]]));
  assert.deepEqual(per(run([u('a', 'sa', 'T1')])), { T1: [1, 1, 1], T2: [0, 0, 0] }, 'home System Admin with the capability');
  assert.deepEqual(per(run([u('a', 'sa', 'T1')], [], [], [], [])), { T1: [1, 0, 1], T2: [0, 0, 0] }, 'without the grant: 0 at cutover, 1 after CS-T1');
  assert.deepEqual(per(run([u('a', 'sa', 'T1')], [{ id: 'm', userId: 'a', tenantId: 'T1', status: 'ACTIVE' }], [{ membershipId: 'm', roleId: 'hr' }])), { T1: [1, 0, 0], T2: [0, 0, 0] }, 'a membership role takes precedence over the home role');
  assert.deepEqual(per(run([u('a', 'hr', 'T1')], [{ id: 'm', userId: 'a', tenantId: 'T2', status: 'ACTIVE' }], [{ membershipId: 'm', roleId: 'sa' }, { membershipId: 'm', roleId: 'hr' }])), { T1: [0, 0, 0], T2: [0, 0, 0] }, 'more than one membership role grants nothing');
  assert.deepEqual(per(run([u('a', 'hr', 'T1')], [{ id: 'm', userId: 'a', tenantId: 'T2', status: 'ACTIVE' }], [{ membershipId: 'm', roleId: 'sa_old' }])), { T1: [0, 0, 0], T2: [0, 0, 0] }, 'a deleted membership role grants nothing');
  assert.deepEqual(per(run([u('a', 'sa', 'T1')], [{ id: 'm', userId: 'a', tenantId: 'T1', status: 'REMOVED' }])), { T1: [1, 0, 0], T2: [0, 0, 0] }, 'a non-active membership blocks the release home fallback but not the baseline one');
  assert.deepEqual(per(run([u('a', 'sa', 'T1')], [{ id: 'm', userId: 'a', tenantId: 'T2', status: 'ACTIVE' }])), { T1: [1, 1, 1], T2: [1, 0, 0] }, 'baseline: global System Admin + active membership; release: membership without role outside home grants nothing');
  assert.deepEqual(per(run([u('a', 'sa', 'T1')], [], [], [{ agencyId: 'ag-T1', allow: false }])), { T1: [1, 0, 0], T2: [0, 0, 0] }, 'agency deny removes the capability (home source)');
  assert.deepEqual(per(run([u('a', 'sa', 'T1')], [], [], [{ agencyId: 'ag-T1', allow: true }], [])), { T1: [1, 1, 1], T2: [0, 0, 0] }, 'agency allow adds the capability (home source)');
  assert.deepEqual(per(run([u('a', 'hr', 'T1')], [{ id: 'm', userId: 'a', tenantId: 'T2', status: 'ACTIVE' }], [{ membershipId: 'm', roleId: 'sa' }], [{ agencyId: 'ag-T1', allow: false }])), { T1: [0, 0, 0], T2: [0, 1, 1] }, 'agency overrides never travel to a membership role');
  assert.deepEqual(per(run([u('a', 'sa', 'T1', { status: 'INACTIVE' })])), { T1: [0, 0, 0], T2: [0, 0, 0] }, 'inactive users never count');
  assert.deepEqual(per(run([u('a', 'sa_old', 'T1')])), { T1: [1, 0, 0], T2: [0, 0, 0] }, 'baseline: deleted global role name still matches; release: no grants');
  assert.deepEqual(per(run([u('a', 'sa', 'T3')])), { T1: [0, 0, 0], T2: [0, 0, 0] }, 'suspended tenants are not counted');
  assert.equal(computeAdministrators.length, 1); // one input object: membership_permission_overrides is not an input
});

// ── T09 validator ────────────────────────────────────────────────────────────
test('T09 the validator rejects tampered and leaking bundles', () => {
  const src = T03.bundle; assert.ok(src);
  const cp = (name) => { const d = join(scratch, `v-${name}`); rmSync(d, { recursive: true, force: true }); cpSync(src, d, { recursive: true }); return d; };
  const rehash = (d) => { const m = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8')); for (const f of Object.keys(m.files)) m.files[f] = createHash('sha256').update(readFileSync(join(d, f))).digest('hex'); writeFileSync(join(d, 'manifest.json'), JSON.stringify(m)); };
  const rules = (d, o) => validateBundle(d, o).map((p) => p.rule);
  assert.deepEqual(rules(cp('clean')), []);
  { const d = cp('tamper'); writeFileSync(join(d, '7b-02.json'), readFileSync(join(d, '7b-02.json'), 'utf8').replace('VERIFIED', 'FINDING')); assert.ok(rules(d).includes('S-CHECKSUM')); }
  const inject = (name, text, rule) => { const d = cp(name); writeFileSync(join(d, 'SUMMARY.md'), readFileSync(join(d, 'SUMMARY.md'), 'utf8') + `\n${text}\n`); rehash(d); assert.ok(rules(d).includes(rule), `${rule}: ${rules(d)}`); };
  inject('email', 'contact person@synthetic.invalid', 'C-EMAIL');
  inject('url', 'postgresql://u:p@h:5432/db', 'C-CONNECTION_STRING');
  inject('uuid', '123e4567-e89b-12d3-a456-426614174000', 'C-UUID');
  inject('cuid', 'clh3k9z8x0000abcdefghijkl', 'C-CUID');
  inject('kv', '{"password": "hunter2"}', 'C-CREDENTIAL_KEY_VALUE');
  inject('jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.sig', 'C-JWT');
  inject('ev', 'EV[1:abcdef]', 'C-PROVIDER_ENCRYPTED_VALUE');
  inject('ip', 'host 10.20.30.40', 'C-IPV4');
  { const d = cp('probe'); assert.ok(rules(d, { probeValues: ['Synthetic One'] }).length === 0); writeFileSync(join(d, 'SUMMARY.md'), 'secret-probe-value-xyz'); rehash(d); assert.ok(rules(d, { probeValues: ['secret-probe-value-xyz'] }).includes('C-PROBE-VALUE')); }
  const editItems = (name, fn, rule) => { const d = cp(name); const f = join(d, 'items.json'); const x = JSON.parse(readFileSync(f, 'utf8')); fn(x.items); writeFileSync(f, JSON.stringify(x)); for (const i of x.items) { const g = join(d, `${i.id}.json`); const y = JSON.parse(readFileSync(g, 'utf8')); writeFileSync(g, JSON.stringify({ ...y, status: i.status, basis: i.basis, restorePart: i.restorePart })); } rehash(d); assert.ok(rules(d).includes(rule), `${rule}: ${rules(d)}`); };
  editItems('i36', (it) => { it.find((i) => i.item === 36).status = 'VERIFIED'; }, 'R-ITEM36');
  editItems('i22', (it) => { it.find((i) => i.item === 22).restorePart = 'VERIFIED'; }, 'R-ITEM22-RESTORE');
  editItems('proj', (it) => { const i = it.find((x) => x.item === 13); i.basis = ['PROJECTION']; i.status = 'VERIFIED'; }, 'R-BASIS');
  editItems('missing', (it) => { it.splice(it.findIndex((i) => i.item === 5), 1); }, 'S-ITEM-SET');
  { const d = cp('det'); const f = join(d, 'run.json'); const x = JSON.parse(readFileSync(f, 'utf8')); x.determination.value = 'PHASE_7B_COMPLETED_PROPOSED'; writeFileSync(f, JSON.stringify(x)); rehash(d); assert.ok(rules(d).includes('R-SYNTHETIC-DETERMINATION')); }
  { const d = cp('extra'); writeFileSync(join(d, 'notes.txt'), 'x'); assert.ok(rules(d).includes('S-UNLISTED-FILE')); }
});

// ── T10 storage ──────────────────────────────────────────────────────────────
function fakeS3() {
  const calls = [];
  const now = Date.now();
  const objects = [
    { Key: 'documents/emp-one/passport.pdf', Size: 100, LastModified: new Date(now - 864e5), acl: 'public' },
    { Key: 'documents/emp-two/contract.pdf', Size: 200, LastModified: new Date(now - 864e5), acl: 'private' },
    { Key: 'avatars/user-one.jpg', Size: 50, LastModified: new Date(now - 864e5), acl: 'private' },
    { Key: 'backups/synthetic-full.dump', Size: 4096, LastModified: new Date(now - 3 * 36e5), acl: 'private' },
  ];
  const pub = [{ Grantee: { URI: 'http://acs.amazonaws.com/groups/global/AllUsers' }, Permission: 'READ' }];
  const s3 = { async send(cmd) {
    const n = cmd.constructor.name; calls.push(n); const i = cmd.input;
    if (n === 'GetBucketPolicyCommand') { const e = new Error('none'); e.name = 'NoSuchBucketPolicy'; throw e; }
    if (n === 'GetBucketAclCommand') return { Grants: [] };
    if (n === 'GetBucketCorsCommand') return { CORSRules: [{ AllowedOrigins: ['https://app.synthetic.invalid'], AllowedMethods: ['GET'] }] };
    if (n === 'ListObjectsV2Command') return { Contents: objects.filter((o) => !i.Prefix || o.Key.startsWith(i.Prefix)).map(({ acl, ...o }) => o), IsTruncated: false };
    if (n === 'GetObjectAclCommand') return { Grants: objects.find((o) => o.Key === i.Key).acl === 'public' ? pub : [] };
    throw new Error(`unexpected ${n}`);
  } };
  return { s3, calls };
}
test('T10 storage: only metadata commands are sent; classification counts; no key leaves memory', async () => {
  const { s3, calls } = fakeS3();
  const C = require('@aws-sdk/client-s3');
  const ro = readOnlyS3(s3);
  for (const cmd of [new C.GetObjectCommand({ Bucket: 'b', Key: 'k' }), new C.PutObjectAclCommand({ Bucket: 'b', Key: 'k', ACL: 'private' }), new C.DeleteObjectCommand({ Bucket: 'b', Key: 'k' }), new C.HeadObjectCommand({ Bucket: 'b', Key: 'k' }), new C.PutBucketPolicyCommand({ Bucket: 'b', Policy: '{}' })]) {
    await assert.rejects(() => ro.send(cmd), (e) => e instanceof Refusal && e.code === 'S3_COMMAND_REFUSED');
  }
  assert.deepEqual(calls, [], 'refused commands never reach the client');
  const res = await assessStorage(ro, { bucket: 'syn-bucket', backupBucket: 'syn-bucket', backupPrefix: 'backups/' });
  assert.ok(calls.every((n) => ['ListObjectsV2Command', 'GetBucketPolicyCommand', 'GetBucketAclCommand', 'GetBucketCorsCommand', 'GetObjectAclCommand'].includes(n)));
  assert.equal(res.listing.objects, 4); assert.equal(res.listing.classes.confidential.publicRead, 1);
  assert.equal(res.bucket.policy.present, false); assert.equal(res.backupBucket.objects, 1); assert.equal(res.backupBucket.publicRead, false);
  const text = JSON.stringify(res);
  assert.ok(!/documents\/|avatars\/|backups\/|passport|contract|synthetic\.invalid/.test(text), 'no key, name or origin in the result');
});

// ── T11 provider ─────────────────────────────────────────────────────────────
test('T11 provider export reduction keeps no secret value', () => {
  const s = summarizeApp({ spec: { envs: [{ key: 'JWT_SECRET', value: 'EV[1:abc]', type: 'SECRET' }, { key: 'SOME_API_TOKEN', value: 'plain-token-value', type: 'GENERAL' }, { key: 'NODE_ENV', value: 'production' }, { key: 'CUSTOM_FLAG', value: 'x-value' }] } });
  const t = JSON.stringify(s);
  assert.ok(!t.includes('EV[') && !t.includes('plain-token-value') && !t.includes('x-value'));
  assert.deepEqual(s.config.plaintextSecretLike, ['SOME_API_TOKEN']); assert.equal(s.config.values.NODE_ENV, 'production'); assert.deepEqual(s.config.otherNames, ['CUSTOM_FLAG']);
  // Frontend (static site) build-time variables: names only; a secret-looking name is flagged (item 8 FE-01).
  const f = summarizeApp({ spec: { static_sites: [{ name: 'web', envs: [{ key: 'VITE_API_URL', value: 'https://api.synthetic.invalid' }, { key: 'VITE_MAPS_API_KEY', value: 'fe-key-value' }] }] } });
  assert.deepEqual(f.frontend, { staticSites: 1, envNames: ['VITE_API_URL', 'VITE_MAPS_API_KEY'], secretLikeNames: ['VITE_MAPS_API_KEY'] });
  assert.ok(!JSON.stringify(f).includes('fe-key-value') && !JSON.stringify(f).includes('api.synthetic.invalid'));
});

// ── T12 evidence location ────────────────────────────────────────────────────
test('T12 refuses an evidence folder inside the repository (and creates nothing there)', () => {
  const inside = resolve(TK, 'evidence-should-not-exist');
  const t = targetFile(join(scratch, 'targets'), 'tw_priv', 'ro_ok');
  const r = cli('assess-db.mjs', ['identify', `--target=${t}`, `--out=${inside}`], { PHASE7B_PGPASSWORD: PASSWORDS.ro_ok });
  assert.equal(r.status, 3); assert.match(r.out, /OUTPUT_INSIDE_REPOSITORY/); assert.ok(!existsSync(inside));
});

// ── T13 statement guard ──────────────────────────────────────────────────────
test('T13 the statement guard admits only read-only statements', () => {
  for (const ok of ['SELECT 1', 'WITH x AS (SELECT 1) SELECT * FROM x', 'SHOW server_version', 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'BEGIN TRANSACTION READ ONLY', 'ROLLBACK', 'COMMIT', "SET LOCAL statement_timeout = '500'", "SELECT 'insert into x' AS literal", 'SELECT "update" FROM t']) assert.doesNotThrow(() => assertReadOnlySql(ok), ok);
  for (const bad of ['INSERT INTO t VALUES (1)', 'WITH d AS (DELETE FROM t RETURNING 1) SELECT * FROM d', 'SELECT * FROM t FOR UPDATE', 'SELECT * FROM t FOR SHARE', 'SELECT 1; DROP TABLE t', 'BEGIN', 'SELECT set_config(\'x\', \'1\', false)', "SELECT nextval('s')", 'SELECT pg_advisory_lock(1)', 'COPY t TO STDOUT', 'SET ROLE postgres', "SET default_transaction_read_only = off", 'CREATE TABLE x (id int)', 'SELECT pg_terminate_backend(1)', 'SELECT dblink(\'x\', \'y\')', 'VACUUM t', 'LOCK TABLE t', 'CALL p()', "DO $$ BEGIN END $$", 'SELECT pg_sleep(10)', 'SELECT lo_import(\'/etc/passwd\')']) assert.throws(() => assertReadOnlySql(bad), Refusal, bad);
});

// ── T15 generated documentation in sync ─────────────────────────────────────
test('T15 QUERIES.md and ITEM-MAP.md match the code (gen-docs.mjs --check)', () => {
  const r = cli('gen-docs.mjs', ['--check']); assert.equal(r.status, 0, r.out);
});

// ── T14 no application / local-only module ───────────────────────────────────
test('T14 the toolkit imports no application module and no local-only tool', () => {
  const files = allFiles(TK).filter((f) => f.endsWith('.mjs') && !f.includes(`${join('test', '')}`));
  for (const f of files) {
    const t = readFileSync(f, 'utf8');
    const imports = [...t.matchAll(/(?:import\s[^'"]*from\s*|import\(|require\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const i of imports) {
      assert.ok(!/@nestjs|@prisma\/client|prisma\/client|\/src\/|administration-impact|permission-admin|release-migrate|guarded-executor|negative-controls|dist\//.test(i), `${f} imports ${i}`);
    }
    assert.ok(!/ts-node|ts\.transpile.*app\.module|NestFactory|PrismaClient/.test(t), `${f} loads application code`);
  }
  // The only TypeScript sources evaluated are the two pure, import-free policy files.
  const transpiled = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/join\(BACKEND, 'src', ([^)]+)\)/g)].map((m) => m[1]));
  assert.deepEqual(transpiled, ["'common', 'storage', 'storage-asset-policy.ts'"]);
});
