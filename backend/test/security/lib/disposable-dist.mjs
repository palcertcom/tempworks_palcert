// Phase 7A (E5) — disposable copies of the compiled application for the
// negative-control (mutation) runner.
//
// A mutation is NEVER applied to the authoritative release artifact
// (backend/dist). Each control gets its own copy:
//
//   <root>/dist          a byte-for-byte copy of backend/dist (the mutation target)
//   <root>/node_modules  symlink → backend/node_modules (read-only dependency resolution)
//   <root>/prisma        symlink → backend/prisma (release migrations read by the
//                        schema readiness check; nothing writes there)
//
// The layout mirrors backend/, so every `__dirname`-relative path inside the
// compiled code (dist/scripts/dr, ../../prisma/release) resolves inside the
// copy or to the read-only originals. The copy is disposed after success,
// failure, timeout and interruption (process signal handlers call
// disposeAll()); the authoritative tree is hashed before and after and any
// difference fails the run.
//
// Unit-tested by selftest/disposable-dist.selftest.mjs.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const sha = (b) => createHash('sha256').update(b).digest('hex');
export const sha256File = (p) => sha(readFileSync(p));
const occurrences = (s, f) => s.split(f).length - 1;

/** Deterministic hash of a directory tree: sorted relative paths + file hashes (symlinks by target name). */
export function treeHash(dir) {
  const h = createHash('sha256');
  let files = 0;
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      const rel = relative(dir, p).split(sep).join('/');
      if (st.isDirectory()) { h.update(`d ${rel}\n`); walk(p); }
      else if (st.isFile()) { h.update(`f ${rel} ${sha256File(p)}\n`); files += 1; }
      else h.update(`o ${rel}\n`);
    }
  };
  walk(dir);
  return { hash: h.digest('hex'), files };
}

/** Copies currently alive in this process (disposed by disposeAll on exit / signal). */
export const activeCopies = new Set();

/**
 * Create a disposable copy of `backendDir/dist` under `root` (which must not
 * exist yet and must lie outside the authoritative dist).
 */
export function createDisposableDist({ backendDir, root, links = ['node_modules', 'prisma'] }) {
  const authoritative = resolve(backendDir, 'dist');
  const absRoot = resolve(root);
  if (absRoot === authoritative || absRoot.startsWith(authoritative + sep)) throw new Error('disposable copy root lies inside the authoritative dist');
  if (existsSync(absRoot)) throw new Error(`disposable copy root already exists: ${absRoot}`);
  mkdirSync(absRoot, { recursive: true });
  const copy = { root: absRoot, dist: join(absRoot, 'dist'), disposed: false };
  activeCopies.add(copy);
  try {
    cpSync(authoritative, copy.dist, { recursive: true, dereference: false, errorOnExist: true, force: false });
    for (const l of links) if (existsSync(join(backendDir, l))) symlinkSync(resolve(backendDir, l), join(absRoot, l), 'dir');
    const a = treeHash(authoritative); const c = treeHash(copy.dist);
    if (a.hash !== c.hash) throw new Error('the disposable copy differs from the authoritative dist');
    copy.baseHash = c.hash; copy.files = c.files;
  } catch (e) { disposeCopy(copy); throw e; }
  return copy;
}

/**
 * Apply text edits to files of the COPY (paths relative to dist/src). Each
 * anchor must occur exactly `count` (default 1) times, and every edited file
 * must actually change. Returns per-file original / mutated hashes.
 */
export function applyEditsToCopy(copy, edits) {
  if (copy.disposed) throw new Error('copy already disposed');
  const text = new Map();
  const original = new Map();
  for (const e of edits) {
    const p = join(copy.dist, 'src', e.file);
    if (!resolve(p).startsWith(copy.dist + sep)) throw new Error(`edit target escapes the copy: ${e.file}`);
    if (!text.has(p)) { const b = readFileSync(p); original.set(p, sha(b)); text.set(p, b.toString('utf8')); }
    const n = occurrences(text.get(p), e.find);
    if (n !== (e.count ?? 1)) throw new Error(`anchor occurs ${n}x (expected ${e.count ?? 1}) in ${e.file}: ${e.find}`);
    text.set(p, text.get(p).split(e.find).join(e.replace));
  }
  const files = [];
  for (const [p, t] of text) {
    writeFileSync(p, t);
    const mutated = sha256File(p);
    if (mutated === original.get(p)) throw new Error(`mutation did not change ${relative(copy.dist, p)}`);
    files.push({ file: relative(copy.root, p).split(sep).join('/'), originalSha256: original.get(p), mutatedSha256: mutated });
  }
  copy.mutations = files;
  return files;
}

/** The mutated files of the copy still hold exactly the mutation (nothing rewrote them during the run). */
export function verifyMutationsIntact(copy) {
  return (copy.mutations ?? []).every((m) => existsSync(join(copy.root, m.file)) && sha256File(join(copy.root, m.file)) === m.mutatedSha256);
}

export function disposeCopy(copy) {
  if (!copy || copy.disposed) return true;
  rmSync(copy.root, { recursive: true, force: true });
  copy.disposed = !existsSync(copy.root);
  if (copy.disposed) activeCopies.delete(copy);
  return copy.disposed;
}

export function disposeAll() {
  let ok = true;
  for (const c of [...activeCopies]) ok = disposeCopy(c) && ok;
  return ok;
}

/** Reject after `ms` (a control that hangs is a failed, disposed run — never an endless one). */
export function withTimeout(promise, ms, label) {
  let t;
  return Promise.race([
    promise.finally(() => clearTimeout(t)),
    new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(`${label} exceeded ${ms} ms`), { code: 'CONTROL_TIMEOUT' })), ms); }),
  ]);
}

/**
 * Run `fn(copy, mutations)` on a fresh disposable copy with `edits` applied;
 * the copy is disposed whatever happens (success, throw, timeout), and the
 * authoritative tree must hash the same afterwards.
 */
export async function withDisposableDist({ backendDir, root, edits, timeoutMs = 20 * 60_000, label = 'control' }, fn) {
  const authoritative = resolve(backendDir, 'dist');
  const before = treeHash(authoritative).hash;
  const copy = createDisposableDist({ backendDir, root });
  const record = { root: copy.root, baseHash: copy.baseHash, authoritativeBefore: before };
  let result; let error = null;
  try {
    record.mutations = applyEditsToCopy(copy, edits);
    result = await withTimeout(Promise.resolve().then(() => fn(copy, record.mutations)), timeoutMs, label);
    record.mutationsIntact = verifyMutationsIntact(copy);
    if (!record.mutationsIntact) throw new Error('a mutated file of the copy changed during the run');
  } catch (e) { error = e; }
  finally {
    record.disposed = disposeCopy(copy);
    record.authoritativeAfter = treeHash(authoritative).hash;
    record.authoritativeUnchanged = record.authoritativeAfter === before;
  }
  if (!record.disposed) error = error ?? new Error(`disposable copy not removed: ${copy.root}`);
  if (!record.authoritativeUnchanged) error = new Error('the authoritative dist changed during the control');
  return { result, error, record };
}
