// Local pilot: fallback cleanup, for when the pilot process ended without
// its own shutdown (power loss, killed terminal). Removes ONLY what the
// pilot fixture created inside this checkout, after the instance token check
// of pg-instance.mjs (it refuses a data directory it cannot prove is its
// own). The fixture lock is left to its own stale-holder handling. Never
// touches another PostgreSQL or any other service.
//   node test/pilot/cleanup.mjs <work-dir>
import { existsSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join, resolve } from 'node:path';
import { WORK_DIR, ENV_FILE, IDS_FILE } from '../security/lib/paths.mjs';
import { destroyInstance, pgPort } from '../security/lib/pg-instance.mjs';

const WORK = process.argv[2] ? resolve(process.argv[2]) : null;
const open = (port) => new Promise((done) => {
  const c = createConnection({ host: '127.0.0.1', port });
  c.once('connect', () => { c.destroy(); done(true); }); c.once('error', () => done(false));
  c.setTimeout(1000, () => { c.destroy(); done(false); });
});
const leftovers = [];
try { destroyInstance(); } catch (e) { leftovers.push(`instance: ${e.message}`); }
const paths = [ENV_FILE, IDS_FILE, join(WORK_DIR, 'server'), join(WORK_DIR, 'home'), ...(WORK ? ['spa', 'LOGINS.txt', 'READY.json', 'STOP'].map((p) => join(WORK, p)) : [])];
for (const p of paths) rmSync(p, { recursive: true, force: true });
for (const p of [join(WORK_DIR, 'pg'), ENV_FILE, IDS_FILE, join(WORK_DIR, 'server'), join(WORK_DIR, 'home'), ...(WORK ? [join(WORK, 'spa'), join(WORK, 'LOGINS.txt')] : [])]) if (existsSync(p)) leftovers.push(p);
for (const p of [39125, 5173, 39123, pgPort()]) if (await open(p)) leftovers.push(`port ${p} is in use (not stopped by this tool)`);
console.log(leftovers.length ? `CLEANUP INCOMPLETE: ${leftovers.join('; ')}` : 'CLEANUP OK: pilot data, credentials and build removed; pilot ports closed');
process.exitCode = leftovers.length ? 1 : 0;
