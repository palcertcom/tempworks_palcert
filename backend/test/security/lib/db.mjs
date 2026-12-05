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

// Phase 5 (REV-060 / REV-061 / REV-063): a dedicated connection with an open
// transaction, so a test can take ROW locks (FOR UPDATE / FOR SHARE), park a
// concurrent request on them, change state, and then commit or roll back.
export async function txClient() {
  const p = await getPool();
  const c = await p.connect();
  await c.query('BEGIN');
  let open = true;
  return {
    query: (sql, params = []) => c.query(sql, params).then((r) => r.rows),
    async commit() { if (!open) return; open = false; try { await c.query('COMMIT'); } finally { c.release(); } },
    async rollback() { if (!open) return; open = false; try { await c.query('ROLLBACK'); } finally { c.release(); } },
    /** Wait until another backend of this database is waiting on a lock (the parked request). */
    async waitForWaiter(timeoutMs = 15_000) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        const r = await q(`SELECT count(*)::int n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`);
        if (r[0].n > 0) return true;
        await new Promise((res) => setTimeout(res, 50));
      }
      return false;
    },
  };
}
