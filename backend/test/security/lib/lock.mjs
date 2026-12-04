// Exclusive lock for everything that touches the fixture (REV-011).
//
// The fixture build and the runner rewrite the same instance, databases and
// credentials file. Two of them running at once could interleave destructive
// steps, so each takes this lock first. The lock file is created atomically
// (O_EXCL). A lock whose holder process no longer exists is stale and is
// taken over; a live holder makes the second process refuse (exit 2).
// A child started by the lock holder (the runner starts the fixture build)
// inherits the lock through SECFIX_LOCK_TOKEN.
import { openSync, writeSync, closeSync, readFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { WORK_DIR } from './paths.mjs';
import { SafetyError } from './safety.mjs';

export const LOCK_FILE = join(WORK_DIR, '.secfix.lock');

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export function acquireLock(purpose, { file = LOCK_FILE, env = process.env } = {}) {
  mkdirSync(WORK_DIR, { recursive: true });
  if (existsSync(file) && env.SECFIX_LOCK_TOKEN) {
    const cur = JSON.parse(readFileSync(file, 'utf8'));
    if (cur.token === env.SECFIX_LOCK_TOKEN && alive(cur.pid)) return { inherited: true, token: cur.token, release() {} };
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx', 0o600);
      const token = randomBytes(16).toString('hex');
      writeSync(fd, JSON.stringify({ pid: process.pid, purpose, token, at: new Date().toISOString() }));
      closeSync(fd);
      let released = false;
      const release = () => {
        if (released) return; released = true;
        try { const cur = JSON.parse(readFileSync(file, 'utf8')); if (cur.token === token) rmSync(file, { force: true }); } catch { /* gone */ }
      };
      process.once('exit', release);
      return { inherited: false, token, release };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let cur = null;
      try { cur = JSON.parse(readFileSync(file, 'utf8')); } catch { /* unreadable: treat as stale */ }
      if (cur && alive(cur.pid)) {
        throw new SafetyError(`another fixture process holds the lock (pid ${cur.pid}, ${cur.purpose}, since ${cur.at}); concurrent builds/runs are not allowed`);
      }
      rmSync(file, { force: true }); // stale lock: holder is gone
    }
  }
  throw new SafetyError('could not acquire the fixture lock');
}
