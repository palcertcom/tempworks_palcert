// Phase 7A (P7-MIG-01) — rebuild a database with the LEGACY schema recipe of
// a given git revision, exactly as that revision defined it:
//
//   1. `prisma db push` of that revision's prisma/schema.prisma
//   2. that revision's hand-written SQL (prisma/run-all-migrations.ts)
//   3. that revision's folder migrations (all, or the named subset), each
//      executed with psql ON_ERROR_STOP; recorded in _prisma_migrations
//      (`prisma migrate resolve --applied`) ONLY when its SQL succeeded
//   4. that revision's start-up DDL: main.ts runStartupMigrations() and
//      PrismaService dropPolymorphicFkConstraints() + healAdditiveDrift(),
//      extracted verbatim from the revision's source and run once
//
// Used to reconstruct the ORIGINAL IMPORTED schema (revision 63527e8, the
// imported snapshot's code) and the PHASE 6 schema (eff19b7). The files are
// read with `git archive`; nothing in the working tree is modified. The
// result is a local synthetic database: it is NOT claimed to equal any
// production catalog (that is a Phase 7B read-only fact).
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const REPO = resolve(BACKEND, '..');
const BIN = (n) => join(BACKEND, 'node_modules', '.bin', n);

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

/** Matching-brace extraction of a function / method body starting at `marker`. */
export function extractBlock(src, marker) {
  const start = src.indexOf(marker);
  if (start < 0) throw new Error(`marker not found: ${marker}`);
  const open = src.indexOf('{', start + marker.length - 1);
  let depth = 0; let i = open; let inStr = null; let esc = false;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); continue; }
    if (ch === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`unbalanced block: ${marker}`);
}

export function folderMigrationNames(dir) {
  return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'migration.sql'))).map((d) => d.name).sort();
}

/**
 * @param cluster  startThrowawayCluster() result
 * @param db       database name (created here, must not exist)
 * @param o.ref    git revision whose recipe is used
 * @param o.work   scratch directory INSIDE backend/ (module resolution)
 * @param o.folders 'all' | string[]
 * @returns report { steps, folder: [{name, exit, recorded}], boot: {...} }
 */
export function buildRecipeDb(cluster, db, { ref, work, folders = 'all', postconditions = null, create = true }) {
  const report = { ref, db, steps: [], folder: [], boot: null };
  rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true });
  const ar = spawnSync('bash', ['-c', `git -C "${REPO}" archive "${ref}" backend/prisma backend/src/main.ts backend/src/prisma/prisma.service.ts | tar -x -C "${work}"`], { encoding: 'utf8' });
  if (ar.status !== 0) throw new Error(`git archive ${ref} failed: ${ar.stderr}`);
  const R = join(work, 'backend');
  if (create) cluster.psql('postgres', `CREATE DATABASE "${db}"`);
  // An adapter may supply its own allow-listed child environment
  // (the security fixture's allow-listed environment; it refuses PG* variables).
  let env;
  if (cluster.childEnv) env = cluster.childEnv(db);
  else {
    env = { ...process.env, ...cluster.env(), DATABASE_URL: cluster.url(db), NODE_ENV: 'development' };
    for (const k of ['PGHOST', 'PGPORT', 'PGUSER']) delete env[k];
    env.PATH = `${dirname(process.execPath)}:${env.PATH}`;
  }
  // SQL access: an adapter may supply scalar(db, sql) / execFile(db, file)
  // (the security fixture runs them through the node pg driver; it allows no
  // client binary) and execStatements(db, file) for the statement-by-statement
  // retry (statementRetry: false disables the retry altogether).
  const scalar = (d, q) => (cluster.scalar ? cluster.scalar(d, q) : cluster.psql(d, q));
  const execFile = (d, f) => (cluster.execFile ? cluster.execFile(d, f) : cluster.psqlFile(d, f));
  const statementRetry = cluster.statementRetry !== false;

  const push = sh(BIN('prisma'), ['db', 'push', '--schema', join(R, 'prisma', 'schema.prisma'), '--accept-data-loss'], { cwd: BACKEND, env });
  report.steps.push({ step: 'db push', exit: push.status });
  if (push.status !== 0) throw new Error(`db push (${ref}) failed: ${cluster.redact(push.out).slice(-1500)}`);

  const loose = sh(BIN('ts-node'), ['--transpile-only', join(R, 'prisma', 'run-all-migrations.ts')], { cwd: BACKEND, env });
  const failedLoose = [...loose.out.matchAll(/^\s+· (\S+\.sql): (.*)$/gm)].map((m) => ({ file: m[1], error: m[2].slice(0, 200) }));
  report.steps.push({ step: 'hand-written SQL (run-all-migrations.ts)', exit: loose.status, succeeded: (loose.out.match(/Succeeded: (\d+\/\d+)/) || [])[1] || null, failed: failedLoose });

  const all = folderMigrationNames(join(R, 'prisma', 'migrations'));
  const chosen = folders === 'all' ? all : all.filter((n) => folders.includes(n));
  for (const name of chosen) {
    const file = join(R, 'prisma', 'migrations', name, 'migration.sql');
    let ex = execFile(db, file);
    let recorded = false; let how = ex.status === 0 ? 'sql' : null; let firstError;
    if (ex.status !== 0 && postconditions?.[name]) {
      // MIG-02-type conflict on a `db push` base: re-run the statements one
      // by one outside the migration's transaction (each in autocommit), then
      // record the migration ONLY if every declared postcondition holds.
      firstError = cluster.redact(ex.err).split('\n').find((l) => /ERROR/.test(l))?.slice(0, 240);
      let failedStmts = [];
      if (statementRetry) {
        const body = readFileSync(file, 'utf8').split('\n').filter((l) => !/^\s*(BEGIN|COMMIT);\s*$/.test(l)).join('\n');
        const tmp = join(work, `${name}.stmt.sql`); writeFileSync(tmp, body);
        const r2 = cluster.execStatements ? cluster.execStatements(db, tmp)
          : spawnSync(join(cluster.BIN, 'psql'), ['-d', db, '-X', '-q', '-f', tmp], { env: cluster.env(), encoding: 'utf8' });
        failedStmts = (r2.stderr || '').split('\n').filter((l) => /ERROR/.test(l)).map((l) => cluster.redact(l).replace(/^psql:[^:]+:/, '').slice(0, 200));
      }
      const checks = [];
      for (const pc of postconditions[name]) checks.push({ what: pc.what, ok: scalar(db, pc.sql) === 't' });
      if (checks.every((x) => x.ok)) { ex = { status: 0, err: '' }; how = statementRetry ? 'statement-by-statement; postconditions verified' : 'postconditions verified (no statement retry)'; }
      report.folder.push({ name, exit: 0, recovered: { firstError, statementRetry, failedStatements: failedStmts, postconditions: checks }, recorded: false });
      if (ex.status !== 0) { report.folder[report.folder.length - 1].exit = 3; continue; }
      report.folder.pop();
    }
    if (ex.status === 0) {
      const rs = sh(BIN('prisma'), ['migrate', 'resolve', '--applied', name, '--schema', join(R, 'prisma', 'schema.prisma')], { cwd: BACKEND, env });
      recorded = rs.status === 0;
      if (!recorded) report.steps.push({ step: `resolve ${name}`, exit: rs.status, out: cluster.redact(rs.out).slice(-400) });
    }
    report.folder.push({ name, exit: ex.status, recorded, how, ...(firstError ? { firstError } : {}), error: ex.status ? cluster.redact(ex.err).split('\n').find((l) => /ERROR/.test(l))?.slice(0, 240) : undefined });
  }

  // Start-up DDL of that revision, extracted verbatim.
  const mainSrc = readFileSync(join(R, 'src', 'main.ts'), 'utf8');
  const prismaSrc = readFileSync(join(R, 'src', 'prisma', 'prisma.service.ts'), 'utf8');
  const runStartup = extractBlock(mainSrc, 'async function runStartupMigrations(');
  const heal = extractBlock(prismaSrc, 'private async healAdditiveDrift(');
  const dropFk = extractBlock(prismaSrc, 'private async dropPolymorphicFkConstraints(');
  const harness = `/* generated by scripts/release/lib/recipe-db.mjs from ${ref}; not part of the application */
import { Client } from 'pg';
const resolveStartupSsl = (_u?: string) => false as any;
const logs: string[] = [];
class Logger { constructor(private n: string) {} log(m: string) { logs.push('[' + this.n + '] ' + m); } warn(m: string) { logs.push('[' + this.n + '] WARN ' + m); } error(m: string, e?: any) { logs.push('[' + this.n + '] ERROR ' + m + ' ' + (e?.message ?? e ?? '')); } }
${runStartup}
class Heal {
  logger = new Logger('PrismaService');
  constructor(private c: Client) {}
  async $executeRawUnsafe(sql: string, ...p: any[]) { return (await this.c.query(sql, p)).rowCount; }
  async $queryRawUnsafe<T = any>(sql: string, ...p: any[]): Promise<T> { return (await this.c.query(sql, p)).rows as any; }
  ${dropFk.replace('private async', 'async')}
  ${heal.replace('private async', 'async')}
}
(async () => {
  await runStartupMigrations();
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const h = new Heal(c);
  await h.dropPolymorphicFkConstraints();
  await h.healAdditiveDrift();
  await c.end();
  console.log(JSON.stringify({ logs }));
})().catch((e) => { console.error(e); process.exit(1); });
`;
  const hf = join(R, 'boot-ddl-harness.ts'); writeFileSync(hf, harness);
  const bt = sh(BIN('ts-node'), ['--transpile-only', hf], { cwd: BACKEND, env });
  let logs = [];
  try { logs = JSON.parse(bt.out.trim().split('\n').reverse().find((l) => l.startsWith('{"logs"')) || '{"logs":[]}').logs; } catch { /* reported below */ }
  report.boot = {
    exit: bt.status,
    startupErrors: logs.filter((l) => /ERROR/.test(l)).map((l) => cluster.redact(l).slice(0, 240)),
    heal: (logs.find((l) => /drift-heal: \d+\/\d+/.test(l)) || '').replace(/^.*drift-heal: /, ''),
    healWarnings: logs.filter((l) => /WARN drift-heal/.test(l)).length,
  };
  if (bt.status !== 0) throw new Error(`boot DDL harness (${ref}) failed: ${cluster.redact(bt.out).slice(-1500)}`);
  return report;
}
