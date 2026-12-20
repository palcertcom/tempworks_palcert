// Exclusive lock for everything that touches the fixture (REV-011, REV-015).
//
// The fixture build and the runner rewrite the same instance, databases and
// credentials file. Two of them running at once could interleave destructive
// steps, so each takes this lock first; a process that does NOT obtain the
// lock owns nothing and must not stop, modify or delete any fixture resource.
//
// Guarantees:
// - Atomic, complete creation: the lock content is written to a private
//   temporary file, fsync'ed, and then hard-linked to the lock path. link(2)
//   fails with EEXIST if the lock exists, so a lock file is never observed
//   half-written by this implementation.
// - Holder identity: pid plus the process start time from /proc (protects
//   against pid reuse) plus a random token.
// - Stale takeover is serialised by a takeover guard directory (mkdir is
//   atomic). Inside the guard the lock is re-read and removed only if it is
//   still the same stale lock (same token, holder still dead). A guard left
//   behind by a crashed process is removed only after GUARD_STALE_MS.
// - An unreadable/partial lock (e.g. written by another tool) is treated as
//   live until it is older than UNREADABLE_STALE_MS.
// - release() removes the lock only if it still carries this holder's
//   token, and reports what it did; it never removes another live lock.
// - A child started by the holder (the runner starts the fixture build)
//   inherits the lock through SECFIX_LOCK_TOKEN; it never releases it.
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, rmdirSync, rmSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { WORK_DIR } from './paths.mjs';
import { SafetyError } from './safety.mjs';

export const LOCK_FILE = join(WORK_DIR, '.secfix.lock');
export const GUARD_STALE_MS = 30_000;
export const UNREADABLE_STALE_MS = 60_000;

export function processStartTime(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Field 22 (starttime); the command name (field 2) may contain spaces, so split after ')'.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch { return null; }
}

export function holderAlive(holder) {
  const pid = holder?.pid;
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  if (holder.start) {
    const now = processStartTime(pid);
    if (now !== null && now !== holder.start) return false;   // pid reused by another process
  }
  return true;
}

export function readLock(file = LOCK_FILE) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { state: 'absent' }; throw e; }
  try {
    const holder = JSON.parse(text);
    if (!holder || typeof holder.token !== 'string' || !Number.isInteger(holder.pid)) throw new Error('incomplete');
    return { state: 'present', holder };
  } catch {
    let age = 0; try { age = Date.now() - statSync(file).mtimeMs; } catch { /* vanished */ }
    return { state: 'unreadable', age };
  }
}

function writeComplete(path, content) {
  const fd = openSync(path, 'wx', 0o600);
  try { writeSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
}

function tryCreate(file, holder) {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeComplete(tmp, JSON.stringify(holder));
  try { linkSync(tmp, file); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } finally { rmSync(tmp, { force: true }); }
}

function withTakeoverGuard(file, fn) {
  const guard = `${file}.takeover`;
  try { mkdirSync(guard); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    let age = 0; try { age = Date.now() - statSync(guard).mtimeMs; } catch { /* vanished */ }
    if (age < GUARD_STALE_MS) throw new SafetyError(`another process is taking over the fixture lock (${guard}); retry later`);
    try { rmdirSync(guard); } catch { /* raced */ }
    try { mkdirSync(guard); } catch { throw new SafetyError(`another process is taking over the fixture lock (${guard}); retry later`); }
  }
  try { return fn(); } finally { try { rmdirSync(guard); } catch { /* already gone */ } }
}

export function acquireLock(purpose, { file = LOCK_FILE, env = process.env } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  if (env.SECFIX_LOCK_TOKEN) {
    const cur = readLock(file);
    if (cur.state === 'present' && cur.holder.token === env.SECFIX_LOCK_TOKEN && holderAlive(cur.holder)) {
      return { inherited: true, token: cur.holder.token, held: () => isHeld(file, cur.holder.token), release: () => ({ released: false, reason: 'inherited' }) };
    }
    throw new SafetyError('SECFIX_LOCK_TOKEN does not match a live fixture lock; refusing to run as an inherited holder');
  }
  const token = randomBytes(16).toString('hex');
  const holder = { pid: process.pid, start: processStartTime(process.pid), purpose, token, at: new Date().toISOString() };
  for (let attempt = 0; attempt < 3; attempt++) {
    if (tryCreate(file, holder)) {
      let released = false;
      const release = () => {
        if (released) return { released: false, reason: 'already released' };
        const cur = readLock(file);
        if (cur.state !== 'present' || cur.holder.token !== token) { released = true; return { released: false, reason: 'lock no longer ours', error: 'lock token changed or lock missing while held' }; }
        try { unlinkSync(file); released = true; return { released: true }; } catch (e) { return { released: false, error: e.message }; }
      };
      process.once('exit', () => { if (!released) release(); });
      return { inherited: false, token, held: () => isHeld(file, token), release };
    }
    const cur = readLock(file);
    if (cur.state === 'absent') continue;                        // released between our attempts
    if (cur.state === 'present' && holderAlive(cur.holder)) {
      throw new SafetyError(`another fixture process holds the lock (pid ${cur.holder.pid}, ${cur.holder.purpose}, since ${cur.holder.at}); concurrent builds/runs are not allowed`);
    }
    if (cur.state === 'unreadable' && cur.age < UNREADABLE_STALE_MS) {
      throw new SafetyError(`the fixture lock ${file} is unreadable and recent (${Math.round(cur.age / 1000)} s); it may belong to a live process — refusing`);
    }
    // Stale: remove it only under the takeover guard, and only if unchanged.
    withTakeoverGuard(file, () => {
      const again = readLock(file);
      const same = (cur.state === 'present' && again.state === 'present' && again.holder.token === cur.holder.token && !holderAlive(again.holder))
        || (cur.state === 'unreadable' && again.state === 'unreadable' && again.age >= UNREADABLE_STALE_MS);
      if (same) rmSync(file, { force: true });
    });
  }
  throw new SafetyError('could not acquire the fixture lock');
}

export function isHeld(file, token) {
  const cur = readLock(file);
  return cur.state === 'present' && cur.holder.token === token;
}
