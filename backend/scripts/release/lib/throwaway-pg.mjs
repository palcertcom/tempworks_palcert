// Phase 7A — a throwaway local PostgreSQL cluster for migration and restore
// validation. initdb in a fresh temporary directory, 127.0.0.1 only, random
// port, random superuser password; stopped and deleted by stop().
// Never connects to anything that is not this cluster.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, chownSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function pgBinDir() {
  const base = '/usr/lib/postgresql';
  const v = readdirSync(base).filter((x) => /^\d+$/.test(x)).sort((a, b) => b - a)[0];
  if (!v) throw new Error('no PostgreSQL server binaries under /usr/lib/postgresql');
  return join(base, v, 'bin');
}
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
function pgIds() {
  const line = readFileSync('/etc/passwd', 'utf8').split('\n').find((l) => l.startsWith('postgres:'));
  if (!line) throw new Error('no postgres OS user');
  const f = line.split(':'); return { uid: Number(f[2]), gid: Number(f[3]) };
}
const isRoot = () => process.getuid?.() === 0;
function asPg(cmd, args) {
  const env = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };
  const r = isRoot() ? spawnSync('/usr/sbin/runuser', ['-u', 'postgres', '--', cmd, ...args], { env, encoding: 'utf8' }) : spawnSync(cmd, args, { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

export async function startThrowawayCluster(label = 'cluster') {
  const BIN = pgBinDir();
  const root = mkdtempSync(join(tmpdir(), `tw-${label}-`));
  chmodSync(root, 0o755);
  const data = join(root, 'data');
  const password = randomBytes(18).toString('base64url');
  const port = await freePort();
  const pw = join(root, 'pw'); writeFileSync(pw, password + '\n', { mode: 0o600 });
  if (isRoot()) { const { uid, gid } = pgIds(); chownSync(root, uid, gid); chownSync(pw, uid, gid); }
  asPg(join(BIN, 'initdb'), ['-D', data, '-U', 'postgres', '--auth=scram-sha-256', `--pwfile=${pw}`, '-E', 'UTF8', '--locale=C.UTF-8']);
  rmSync(pw, { force: true });
  asPg(join(BIN, 'pg_ctl'), ['-D', data, '-l', join(root, 'pg.log'), '-w', '-o', `-p ${port} -c listen_addresses=127.0.0.1 -k ${root} -c max_connections=200`, 'start']);
  const url = (db) => `postgresql://postgres:${password}@127.0.0.1:${port}/${db}?sslmode=disable`;
  const env = () => ({ PATH: `${BIN}:/usr/bin:/bin`, PGPASSWORD: password, LANG: 'C.UTF-8', PGHOST: '127.0.0.1', PGPORT: String(port), PGUSER: 'postgres' });
  const psql = (db, sql, { allowFail = false } = {}) => {
    const r = spawnSync(join(BIN, 'psql'), ['-d', db, '-tAX', '-v', 'ON_ERROR_STOP=1', '-c', sql], { env: env(), encoding: 'utf8' });
    if (r.status !== 0 && !allowFail) throw new Error(`psql(${db}): ${r.stderr}`);
    return allowFail ? { status: r.status, out: r.stdout.trim(), err: r.stderr } : r.stdout.trim();
  };
  const psqlFile = (db, file, { single = false } = {}) => {
    const r = spawnSync(join(BIN, 'psql'), ['-d', db, '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...(single ? ['-1'] : []), '-f', file], { env: env(), encoding: 'utf8' });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  const stop = () => {
    try { asPg(join(BIN, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']); } catch { /* already stopped */ }
    rmSync(root, { recursive: true, force: true });
  };
  return { BIN, root, port, password, url, env, psql, psqlFile, stop, redact: (s) => String(s).split(password).join('***') };
}
