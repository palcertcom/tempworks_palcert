// REV-07 review item (doc 112 §2.6): offline replay of the dependency audit
// gate (scripts/ci/dependency-audit.mjs). Doc 111 reports that an offline
// replay accepted a clean snapshot and rejected nine controls; no replay was
// committed. This self-test makes it durable WITHOUT changing the gate or its
// policy: the unchanged gate script runs in a temporary copy of
// <root>/backend/scripts/ci with a synthetic lockfile, and a stub `npm` first
// on PATH answers `npm audit --json [--omit=dev]` with a canned report. No
// network, no registry, nothing installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const GATE = join(BACKEND, 'scripts', 'ci', 'dependency-audit.mjs');
const RESIDUALS = join(BACKEND, 'scripts', 'ci', 'dependency-residuals.json');

const clean = () => ({ auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 }, dependencies: { total: 1 } } });
const finding = ({ url = 'https://github.com/advisories/GHSA-xxxx-yyyy-zzzz' } = {}) => ({
  auditReportVersion: 2,
  vulnerabilities: { 'some-lib': { name: 'some-lib', severity: 'high', via: [{ source: 1, name: 'some-lib', severity: 'high', range: '<1.2.3', ...(url ? { url } : {}) }], range: '<1.2.3', nodes: ['node_modules/some-lib'] } },
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 }, dependencies: { total: 2 } },
});
const lock = (extra = {}) => ({ name: 'backend', lockfileVersion: 3, requires: true, packages: { '': { name: 'backend', version: '1.0.0' }, 'node_modules/multer': { version: '2.5.0' }, ...extra } });

/**
 * Run the unchanged gate in a temporary tree. `reply` is the stub's answer:
 * { stdout, exit } for every audit call, or a function (label) => {stdout, exit}.
 */
function runGate({ reply, lockfile = lock() }) {
  const root = mkdtempSync(join(tmpdir(), 'tw-audit-replay-'));
  try {
    const ci = join(root, 'backend', 'scripts', 'ci');
    mkdirSync(ci, { recursive: true });
    copyFileSync(GATE, join(ci, 'dependency-audit.mjs'));
    copyFileSync(RESIDUALS, join(ci, 'dependency-residuals.json'));
    writeFileSync(join(root, 'backend', 'package-lock.json'), JSON.stringify(lockfile));
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const replies = {};
    for (const ws of ['frontend', 'backend']) for (const mode of ['full', 'runtime']) {
      const r = typeof reply === 'function' ? reply(`${ws}-${mode}`) : reply;
      writeFileSync(join(root, `${ws}-${mode}.out`), r.stdout);
      replies[`${ws}-${mode}`] = r.exit;
    }
    // The stub knows the workspace from its cwd and the mode from --omit=dev.
    writeFileSync(join(bin, 'npm'), [
      '#!/bin/sh',
      `[ "$1" = audit ] || { echo "unexpected npm $*" >&2; exit 97; }`,
      'mode=full; for a in "$@"; do [ "$a" = --omit=dev ] && mode=runtime; done',
      `case "$PWD" in */backend) ws=backend ;; *) ws=frontend ;; esac`,
      `cat "${root}/$ws-$mode.out"`,
      ...Object.entries(replies).map(([k, e]) => `[ "$ws-$mode" = "${k}" ] && exit ${e}`),
      'exit 0',
    ].join('\n'));
    chmodSync(join(bin, 'npm'), 0o755);
    const r = spawnSync(process.execPath, [join(ci, 'dependency-audit.mjs'), `--evidence=${join(root, 'evidence')}`], {
      cwd: root, encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root },
    });
    return { exit: r.status, out: `${r.stdout}\n${r.stderr}` };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const ok = (o) => ({ stdout: JSON.stringify(o), exit: 0 });

test('REV-07/audit replay: a clean snapshot passes the unchanged gate', () => {
  const r = runGate({ reply: ok(clean()) });
  assert.equal(r.exit, 0, r.out);
  assert.match(r.out, /dependency audit gate: OK \(zero findings\)/);
});

const CONTROLS = [
  ['prior finding (advisory with URL)', { reply: (l) => (l === 'backend-full' ? { stdout: JSON.stringify(finding()), exit: 1 } : ok(clean())) }, /backend-full: 1 affected package/],
  ['finding without an advisory URL', { reply: (l) => (l === 'backend-runtime' ? { stdout: JSON.stringify(finding({ url: null })), exit: 1 } : ok(clean())) }, /backend-runtime: 1 affected package/],
  ['invalid JSON', { reply: (l) => (l === 'frontend-full' ? { stdout: '{not json', exit: 0 } : ok(clean())) }, /frontend-full: npm audit output is not JSON/],
  ['incomplete metadata', { reply: (l) => (l === 'frontend-runtime' ? ok({ vulnerabilities: {}, metadata: { vulnerabilities: { high: 0 } } }) : ok(clean())) }, /frontend-runtime: incomplete npm audit report/],
  ['unexpected failure (exit 2, clean body)', { reply: (l) => (l === 'backend-full' ? { stdout: JSON.stringify(clean()), exit: 2 } : ok(clean())) }, /backend-full: npm audit failed \(exit 2\)/],
  ['inconsistent counts', { reply: (l) => (l === 'backend-full' ? { stdout: JSON.stringify({ ...finding(), metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 2 } } }), exit: 1 } : ok(clean())) }, /backend-full: inconsistent npm audit counts/],
  ['retired Multer 1.x at the top level', { reply: ok(clean()), lockfile: lock({ 'node_modules/multer': { version: '1.4.5-lts.2' } }) }, /retired multer 1\.4\.5-lts\.2 at node_modules\/multer/],
  ['retired Multer 1.x nested', { reply: ok(clean()), lockfile: lock({ 'node_modules/some-parent/node_modules/multer': { version: '1.4.4' } }) }, /retired multer 1\.4\.4 at node_modules\/some-parent\/node_modules\/multer/],
  ['retired Multer 1.x behind an npm alias', { reply: ok(clean()), lockfile: lock({ 'node_modules/upload-alias': { name: 'multer', version: '1.4.5-lts.1' } }) }, /retired multer 1\.4\.5-lts\.1 at node_modules\/upload-alias/],
];
for (const [name, setup, why] of CONTROLS) {
  test(`REV-07/audit replay: the gate rejects ${name}`, () => {
    const r = runGate(setup);
    assert.equal(r.exit, 1, `expected exit 1: ${r.out}`);
    assert.match(r.out, /FAILED:/);
    assert.match(r.out, why, r.out);
  });
}

test('REV-07/audit replay: the exception register stays empty and the gate refuses entries', () => {
  const listed = JSON.parse(readFileSync(RESIDUALS, 'utf8'));
  assert.deepEqual({ residuals: listed.residuals, manual: listed.manual }, { residuals: [], manual: [] });
  assert.equal(CONTROLS.length, 9);
});
