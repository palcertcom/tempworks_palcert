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
  if (!pool) pool = new pg.Pool({ connectionString: url, max: 2 });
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
