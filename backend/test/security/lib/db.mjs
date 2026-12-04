// Read-mostly database access for test POST-CONDITIONS (e.g. "the foreign
// document is unchanged after a denied PATCH") and for the few documented
// fixture-level steps that HTTP cannot perform (setting a known 2FA code hash,
// revoking a membership mid-session). Every connection is re-verified against
// the fail-closed guard, including the fixture marker.
import { APPROVED_DATABASES, verifyLiveDatabase } from './safety.mjs';
import { backendRequire, dbUrl, readEnvFile } from './paths.mjs';

const pg = backendRequire('pg');
let pool;
let verified = false;

async function getPool() {
  const url = dbUrl(readEnvFile(), APPROVED_DATABASES.main);
  if (!verified) { await verifyLiveDatabase(pg, url, { requireMarker: true }); verified = true; }
  if (!pool) pool = new pg.Pool({ connectionString: url, max: 3 });
  return pool;
}

export async function q(sql, params = []) {
  const p = await getPool();
  return (await p.query(sql, params)).rows;
}
export async function one(sql, params = []) {
  return (await q(sql, params))[0];
}
export async function closeDb() {
  if (pool) { await pool.end(); pool = undefined; }
}
export const bcrypt = backendRequire('bcryptjs');

// Phase 1.3 (REV-042): hold a server-side advisory lock from the test (same
// key space as the server's `pg_advisory_xact_lock(hashtextextended(key, 0))`)
// so a concurrent request can be parked deterministically at that lock while
// the test changes state, then released. `shared` takes the shared variant.
export async function holdAdvisoryLock(key, { shared = false } = {}) {
  const p = await getPool();
  const c = await p.connect();
  const fn = shared ? 'pg_advisory_lock_shared' : 'pg_advisory_lock';
  await c.query(`SELECT ${fn}(hashtextextended($1, 0))`, [key]);
  let held = true;
  return {
    async release() {
      if (!held) return;
      held = false;
      try { await c.query(`SELECT ${shared ? 'pg_advisory_unlock_shared' : 'pg_advisory_unlock'}(hashtextextended($1, 0))`, [key]); }
      finally { c.release(); }
    },
  };
}
