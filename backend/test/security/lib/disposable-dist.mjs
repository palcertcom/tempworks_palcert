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

// ── Phase 7A-RBAC (E5) — disposable SOURCE copies ───────────────────────────
//
// The permission-safety controls mutate `prisma/permissions/permission-core.cjs`,
// which is not compiled into dist: the safe permission operations run from
// source. A source control therefore gets a disposable copy of the source
// directories it needs, laid out like backend/:
//
//   <root>/prisma, <root>/scripts, <root>/src   byte-for-byte copies (mutation targets)
//   <root>/test/security/fixture                 byte-for-byte copy (imported by scripts/release)
//   <root>/package.json, tsconfig*.json         copies (ts-node / createRequire roots)
//   <root>/node_modules, <root>/dist            symlinks → read-only originals
//
// The authoritative directories are tree-hashed before and after; any change
// fails the control. The copy is disposed after success, failure, timeout and
// interruption exactly like a dist copy (same `activeCopies` set).
// test/security/fixture is imported by scripts/release (migration postconditions):
// copied (and hashed) like the rest, never a mutation target of a source control.
export const SOURCE_DIRS = Object.freeze(['prisma', 'scripts', 'src', 'test/security/fixture']);
export const SOURCE_FILES = Object.freeze(['package.json', 'tsconfig.json', 'tsconfig.build.json']);

/** Combined tree hash of the authoritative source directories. */
export function sourceTreeHash(backendDir, dirs = SOURCE_DIRS) {
  const h = createHash('sha256'); let files = 0;
  for (const d of dirs) { const t = treeHash(resolve(backendDir, d)); h.update(`${d} ${t.hash}\n`); files += t.files; }
  return { hash: h.digest('hex'), files };
}

export function createDisposableSource({ backendDir, root, dirs = SOURCE_DIRS, files = SOURCE_FILES, links = ['node_modules', 'dist'] }) {
  const absRoot = resolve(root);
  for (const d of dirs) { const a = resolve(backendDir, d); if (absRoot === a || absRoot.startsWith(a + sep)) throw new Error(`disposable source root lies inside the authoritative ${d}`); }
  if (existsSync(absRoot)) throw new Error(`disposable copy root already exists: ${absRoot}`);
  mkdirSync(absRoot, { recursive: true });
  const copy = { root: absRoot, dist: null, source: true, disposed: false };
  activeCopies.add(copy);
  try {
    for (const d of dirs) cpSync(resolve(backendDir, d), join(absRoot, d), { recursive: true, dereference: false, errorOnExist: true, force: false });
    for (const f of files) if (existsSync(resolve(backendDir, f))) cpSync(resolve(backendDir, f), join(absRoot, f));
    for (const l of links) if (existsSync(join(backendDir, l))) symlinkSync(resolve(backendDir, l), join(absRoot, l), 'dir');
    const a = sourceTreeHash(backendDir, dirs); const c = sourceTreeHash(absRoot, dirs);
    if (a.hash !== c.hash) throw new Error('the disposable source copy differs from the authoritative source');
    copy.baseHash = c.hash; copy.files = c.files;
  } catch (e) { disposeCopy(copy); throw e; }
  return copy;
}

/** Apply text edits to files of a SOURCE copy (paths relative to the copy root, i.e. backend/). */
export function applySourceEdits(copy, edits) {
  if (copy.disposed) throw new Error('copy already disposed');
  const text = new Map(); const original = new Map();
  for (const e of edits) {
    const p = join(copy.root, e.file);
    if (!resolve(p).startsWith(copy.root + sep) || lstatSync(p).isSymbolicLink()) throw new Error(`edit target escapes the copy: ${e.file}`);
    if (!text.has(p)) { const b = readFileSync(p); original.set(p, sha(b)); text.set(p, b.toString('utf8')); }
    const n = occurrences(text.get(p), e.find);
    if (n !== (e.count ?? 1)) throw new Error(`anchor occurs ${n}x (expected ${e.count ?? 1}) in ${e.file}: ${e.find}`);
    text.set(p, text.get(p).split(e.find).join(e.replace));
  }
  const out = [];
  for (const [p, t] of text) {
    writeFileSync(p, t);
    const mutated = sha256File(p);
    if (mutated === original.get(p)) throw new Error(`mutation did not change ${relative(copy.root, p)}`);
    out.push({ file: relative(copy.root, p).split(sep).join('/'), originalSha256: original.get(p), mutatedSha256: mutated });
  }
  copy.mutations = out;
  return out;
}

/** withDisposableDist for a source copy: the authoritative source directories must hash the same afterwards. */
export async function withDisposableSource({ backendDir, root, edits, timeoutMs = 20 * 60_000, label = 'control' }, fn) {
  const before = sourceTreeHash(backendDir).hash;
  const copy = createDisposableSource({ backendDir, root });
  const record = { root: copy.root, baseHash: copy.baseHash, authoritativeBefore: before, mode: 'source' };
  let result; let error = null;
  try {
    record.mutations = applySourceEdits(copy, edits);
    result = await withTimeout(Promise.resolve().then(() => fn(copy, record.mutations)), timeoutMs, label);
    record.mutationsIntact = verifyMutationsIntact(copy);
    if (!record.mutationsIntact) throw new Error('a mutated file of the copy changed during the run');
  } catch (e) { error = e; }
  finally {
    record.disposed = disposeCopy(copy);
    record.authoritativeAfter = sourceTreeHash(backendDir).hash;
    record.authoritativeUnchanged = record.authoritativeAfter === before;
  }
  if (!record.disposed) error = error ?? new Error(`disposable copy not removed: ${copy.root}`);
  if (!record.authoritativeUnchanged) error = new Error('the authoritative source changed during the control');
  return { result, error, record };
}

/**
 * Parse node:test TAP output into harness-shaped outcomes: a failed test whose
 * error is an assertion (ERR_ASSERTION) is FAIL (assertion evidence); any
 * other failure (hook, timeout, thrown error) is INFRA_ERROR. The id is the
 * test name up to the first space (e.g. "A7-1/2/3").
 */
export function parseTapOutcomes(tap) {
  const lines = String(tap).split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(not ok|ok) \d+ - (.+?)(\s+#\s*(SKIP|TODO).*)?$/.exec(lines[i]);
    if (!m || m[1].length > 0) continue; // top-level tests only
    const name = m[3].trim(); const id = name.split(/\s+/)[0];
    if (m[2] === 'ok') { out.push({ id, name, outcome: m[5] ? 'SKIPPED' : 'PASS' }); continue; }
    let j = i + 1; const block = [];
    while (j < lines.length && /^\s{2,}/.test(lines[j]) && !/^\s*(not ok|ok) \d+ - /.test(lines[j])) block.push(lines[j++]);
    const yaml = block.join('\n');
    const assertion = /code:\s*'ERR_ASSERTION'/.test(yaml) && /failureType:\s*'testCodeFailure'/.test(yaml);
    const reason = (/error:\s*\|?-?\s*(.*)/.exec(yaml)?.[1] ?? '').replace(/^'|'$/g, '').trim();
    out.push({ id, name, outcome: assertion ? 'FAIL' : 'INFRA_ERROR', reason: reason || yaml.slice(0, 240) });
  }
  return out;
}
