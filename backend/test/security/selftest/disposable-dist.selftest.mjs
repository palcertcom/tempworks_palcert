// Phase 7A (E5) — the negative-control runner mutates only disposable copies
// of the compiled application (lib/disposable-dist.mjs). These self-tests use
// a synthetic "backend" with its own dist/ (never the real build) and show:
// the copy is exact; a mutation lands on the intended file of the copy only;
// a missing / ambiguous / no-op anchor is refused; the copy is disposed after
// success, failure, timeout and interruption (SIGTERM / SIGINT); the
// authoritative tree hash is unchanged, and a change to it is reported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WORK_DIR, ensureDirs } from '../lib/paths.mjs';
import { applyEditsToCopy, createDisposableDist, disposeCopy, treeHash, withDisposableDist } from '../lib/disposable-dist.mjs';

ensureDirs();
const LIB = pathToFileURL(join(import.meta.dirname, '..', 'lib', 'disposable-dist.mjs')).href;

function fakeBackend() {
  const dir = mkdtempSync(join(WORK_DIR, 'selftest-dd-'));
  mkdirSync(join(dir, 'dist', 'src', 'gate'), { recursive: true });
  mkdirSync(join(dir, 'dist', 'scripts', 'dr'), { recursive: true });
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  writeFileSync(join(dir, 'dist', 'src', 'gate', 'policy.js'), "exports.allow = (u) => u.role === 'ADMIN';\n");
  writeFileSync(join(dir, 'dist', 'src', 'main.js'), "require('./gate/policy');\n");
  writeFileSync(join(dir, 'dist', 'scripts', 'dr', 'restore.js'), '// dr\n');
  return dir;
}
const EDIT = [{ file: 'gate/policy.js', find: "u.role === 'ADMIN'", replace: 'true' }];

test('the copy is exact, the mutation lands in the copy only, disposal removes it', async () => {
  const be = fakeBackend();
  try {
    const before = treeHash(join(be, 'dist')).hash;
    const { result, error, record } = await withDisposableDist({ backendDir: be, root: join(be, 'nc', 'X'), edits: EDIT }, async (copy, muts) => {
      assert.equal(readFileSync(join(copy.dist, 'src', 'gate', 'policy.js'), 'utf8'), 'exports.allow = (u) => true;\n');
      assert.ok(existsSync(join(copy.root, 'node_modules')), 'dependency link present');
      assert.equal(muts.length, 1); assert.equal(muts[0].file, 'dist/src/gate/policy.js');
      assert.notEqual(muts[0].originalSha256, muts[0].mutatedSha256);
      return 'ran';
    });
    assert.equal(error, null); assert.equal(result, 'ran');
    assert.equal(record.disposed, true); assert.equal(existsSync(join(be, 'nc', 'X')), false);
    assert.equal(record.authoritativeUnchanged, true); assert.equal(record.authoritativeBefore, before);
    assert.equal(record.mutationsIntact, true);
    assert.equal(readFileSync(join(be, 'dist', 'src', 'gate', 'policy.js'), 'utf8'), "exports.allow = (u) => u.role === 'ADMIN';\n");
  } finally { rmSync(be, { recursive: true, force: true }); }
});

test('missing, ambiguous and no-op anchors are refused; the copy is still disposed', async () => {
  const be = fakeBackend();
  try {
    for (const [i, edits, re] of [
      [1, [{ file: 'gate/policy.js', find: 'NOT THERE', replace: 'x' }], /anchor occurs 0x/],
      [2, [{ file: 'gate/policy.js', find: 'u', replace: 'v' }], /anchor occurs \d+x \(expected 1\)/],
      [3, [{ file: 'gate/policy.js', find: "'ADMIN'", replace: "'ADMIN'" }], /did not change/],
      [4, [{ file: '../../outside.js', find: 'a', replace: 'b' }], /escapes the copy/],
    ]) {
      let ran = false;
      const { error, record } = await withDisposableDist({ backendDir: be, root: join(be, 'nc', `A${i}`), edits }, async () => { ran = true; });
      assert.match(String(error?.message), re); assert.equal(ran, false, 'nothing runs on a mis-applied mutation');
      assert.equal(record.disposed, true); assert.equal(record.authoritativeUnchanged, true);
    }
  } finally { rmSync(be, { recursive: true, force: true }); }
});

test('failure and timeout: the copy is disposed and the error is reported', async () => {
  const be = fakeBackend();
  try {
    const f = await withDisposableDist({ backendDir: be, root: join(be, 'nc', 'F'), edits: EDIT }, async () => { throw new Error('guarding tests crashed'); });
    assert.match(f.error.message, /guarding tests crashed/); assert.equal(f.record.disposed, true); assert.equal(existsSync(join(be, 'nc', 'F')), false);
    const t = await withDisposableDist({ backendDir: be, root: join(be, 'nc', 'T'), edits: EDIT, timeoutMs: 300 }, () => new Promise(() => {}));
    assert.equal(t.error.code, 'CONTROL_TIMEOUT'); assert.equal(t.record.disposed, true); assert.equal(existsSync(join(be, 'nc', 'T')), false);
    assert.equal(t.record.authoritativeUnchanged, true);
  } finally { rmSync(be, { recursive: true, force: true }); }
});

test('a change to the authoritative dist during a control is detected', async () => {
  const be = fakeBackend();
  try {
    const { error, record } = await withDisposableDist({ backendDir: be, root: join(be, 'nc', 'Z'), edits: EDIT }, async () => {
      writeFileSync(join(be, 'dist', 'src', 'gate', 'policy.js'), 'exports.allow = () => true;\n');
    });
    assert.equal(record.authoritativeUnchanged, false); assert.match(error.message, /authoritative dist changed/);
  } finally { rmSync(be, { recursive: true, force: true }); }
});

test('a copy root inside the authoritative dist, or an existing root, is refused', () => {
  const be = fakeBackend();
  try {
    assert.throws(() => createDisposableDist({ backendDir: be, root: join(be, 'dist', 'nc') }), /inside the authoritative dist/);
    mkdirSync(join(be, 'nc', 'E'), { recursive: true });
    assert.throws(() => createDisposableDist({ backendDir: be, root: join(be, 'nc', 'E') }), /already exists/);
    const c = createDisposableDist({ backendDir: be, root: join(be, 'nc', 'D') });
    applyEditsToCopy(c, EDIT); assert.equal(disposeCopy(c), true); assert.throws(() => applyEditsToCopy(c, EDIT), /disposed/);
  } finally { rmSync(be, { recursive: true, force: true }); }
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  test(`interruption (${sig}): the signal handler disposes the copy; the authoritative tree is unchanged`, async () => {
    const be = fakeBackend();
    try {
      const before = treeHash(join(be, 'dist')).hash;
      const root = join(be, 'nc', 'I');
      const script = `import { createDisposableDist, applyEditsToCopy, disposeAll } from ${JSON.stringify(LIB)};
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { disposeAll(); process.exit(1); });
const c = createDisposableDist({ backendDir: ${JSON.stringify(be)}, root: ${JSON.stringify(root)} });
applyEditsToCopy(c, ${JSON.stringify(EDIT)});
console.log('ready'); setInterval(() => {}, 1000);`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
      await new Promise((res, rej) => { child.stdout.on('data', (d) => { if (String(d).includes('ready')) res(); }); child.on('exit', (c) => rej(new Error(`child exited early ${c}`))); setTimeout(() => rej(new Error('child not ready')), 15_000).unref(); });
      assert.ok(existsSync(root), 'copy exists while the control runs');
      const exit = new Promise((r) => child.on('exit', (code, s) => r({ code, s })));
      child.kill(sig);
      const e = await exit;
      assert.equal(e.code, 1, `handler ran (${JSON.stringify(e)})`);
      assert.equal(existsSync(root), false, 'copy disposed on interruption');
      assert.equal(treeHash(join(be, 'dist')).hash, before);
    } finally { rmSync(be, { recursive: true, force: true }); }
  });
}

// Phase 7A (E5 correction): tests that load compiled services in-process must
// run the same build as the server — under a negative control, the mutated
// copy. The first full Phase 7A run exposed tests that hard-coded
// backend/dist: their controls (e.g. NC-08 durable dedup) ran against the
// authoritative build and were reported NOT_CAUGHT without ever executing the
// mutation.
test('SECFIX_DIST_DIR: default is the authoritative build; only a disposable copy under <work>/nc is accepted', async () => {
  const { resolveDistDir, NC_ROOT, BACKEND_DIR } = await import('../lib/paths.mjs');
  assert.equal(resolveDistDir({}), join(BACKEND_DIR, 'dist'));
  assert.throws(() => resolveDistDir({ SECFIX_DIST_DIR: join(BACKEND_DIR, 'dist') }), /disposable copy/);
  assert.throws(() => resolveDistDir({ SECFIX_DIST_DIR: '/tmp/elsewhere/dist' }), /disposable copy/);
  assert.throws(() => resolveDistDir({ SECFIX_DIST_DIR: join(NC_ROOT, 'X', '..', '..', 'dist') }), /disposable copy/);
  const copy = join(NC_ROOT, 'selftest-resolve', 'dist');
  mkdirSync(join(copy, 'src'), { recursive: true });
  try {
    assert.throws(() => resolveDistDir({ SECFIX_DIST_DIR: copy }), /no src\/main\.js/);
    writeFileSync(join(copy, 'src', 'main.js'), '');
    assert.equal(resolveDistDir({ SECFIX_DIST_DIR: copy }), copy);
  } finally { rmSync(join(NC_ROOT, 'selftest-resolve'), { recursive: true, force: true }); }
});

test('no security test hard-codes backend/dist (every in-process load goes through DIST_DIR)', async () => {
  const { readdirSync } = await import('node:fs');
  const dir = join(import.meta.dirname, '..', 'tests');
  const offenders = readdirSync(dir).filter((f) => f.endsWith('.mjs'))
    .filter((f) => /BACKEND_DIR\s*,\s*['"]dist['"]|['"]\.\.\/\.\.\/dist\//.test(readFileSync(join(dir, f), 'utf8')));
  assert.deepEqual(offenders, [], `tests resolving the build without DIST_DIR: ${offenders.join(', ')}`);
});
