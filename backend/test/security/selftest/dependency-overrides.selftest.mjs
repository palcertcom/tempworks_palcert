// REV-02 (independent review of cb0e39a). Every dependency that npm
// resolves outside the range its parent declares is listed here, and each one
// is exercised through the call sites this application reaches. No server,
// database, network or environment credentials. The inventory test fails when
// a relation appears, disappears or changes version, so a lockfile change
// cannot widen the exception list without a reviewed edit of this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { BACKEND_DIR, DIST_DIR, backendRequire as req } from '../lib/paths.mjs';

const ROOT_DIR = join(BACKEND_DIR, '..');
const semver = req('semver');

// The relation, the reason it exists and the test below that covers it.
export const OUT_OF_RANGE = [
  { parent: '@nestjs/cli', parentVersion: '11.0.24', dep: 'glob', range: '13.0.6', resolved: '15.0.14', test: 'nest build assets', scope: 'build' },
  { parent: '@nestjs/swagger', parentVersion: '11.4.8', dep: 'js-yaml', range: '5.5.0', resolved: '4.3.3', test: 'OpenAPI YAML' },
  { parent: '@prisma/config', parentVersion: '7.10.1', dep: 'effect', range: '3.20.0', resolved: '3.22.6', test: 'Prisma config' },
  { parent: 'archiver-utils', parentVersion: '2.1.0', dep: 'glob', range: '^7.1.4', resolved: '15.0.14', test: 'archive helpers' },
  { parent: 'archiver-utils', parentVersion: '3.0.4', dep: 'glob', range: '^7.2.3', resolved: '15.0.14', test: 'archive helpers' },
  { parent: 'exceljs', parentVersion: '4.4.0', dep: 'unzipper', range: '^0.10.11', resolved: '0.12.5', test: 'XLSX round trip' },
  { parent: 'exceljs', parentVersion: '4.4.0', dep: 'uuid', range: '^8.3.0', resolved: '11.1.1', test: 'XLSX round trip' },
  { parent: 'prisma', parentVersion: '7.10.1', dep: 'mysql2', range: '3.24.4', resolved: '3.25.0', test: 'MySQL driver loading, offline formatting' },
];

// Walk a lockfile and resolve each dependency as Node would from the parent's
// directory (nearest node_modules first), then compare with the declared range.
function outOfRange(workspace) {
  const lock = JSON.parse(readFileSync(join(workspace, 'package-lock.json'), 'utf8')).packages;
  const find = (from, name) => {
    for (let at = from; ;) {
      const key = (at ? `${at}/` : '') + `node_modules/${name}`;
      if (lock[key]) return key;
      if (!at) return null;
      const i = at.lastIndexOf('/node_modules/');
      at = i < 0 ? '' : at.slice(0, i);
    }
  };
  const found = [];
  for (const [path, meta] of Object.entries(lock)) {
    for (const kind of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const [dep, range] of Object.entries(meta[kind] ?? {})) {
        const at = find(path, dep);
        if (!at) continue;
        if (!semver.satisfies(lock[at].version, range, { includePrerelease: true })) {
          found.push({ path, at, parent: meta.name ?? path.split('node_modules/').pop(), parentVersion: meta.version, dep, range, resolved: lock[at].version });
        }
      }
    }
  }
  return found;
}

// The version a consumer really loads, read from the package.json above the
// module that its own require() resolves.
function loadedFrom(consumerDir, name) {
  let dir = dirname(createRequire(join(consumerDir, 'package.json')).resolve(name));
  for (;;) {
    const file = join(dir, 'package.json');
    if (existsSync(file)) {
      const pkg = JSON.parse(readFileSync(file, 'utf8'));
      if (pkg.name === name) return { version: pkg.version, dir };
    }
    assert.notEqual(dirname(dir), dir, `no package.json for ${name} above ${consumerDir}`);
    dir = dirname(dir);
  }
}

test('REV-02: the relations outside the declared ranges are exactly the reviewed list', () => {
  const backend = outOfRange(BACKEND_DIR);
  const key = (x) => `${x.parent}@${x.parentVersion} ${x.dep} ${x.range} -> ${x.resolved}`;
  assert.deepEqual(backend.map(key).sort(), OUT_OF_RANGE.map(key).sort());
  assert.deepEqual(outOfRange(ROOT_DIR), [], 'the frontend workspace has no relation outside its ranges');
  // The lockfile view must match what each consumer loads, nested copies included.
  for (const x of backend) {
    const loaded = loadedFrom(join(BACKEND_DIR, x.path), x.dep);
    assert.equal(loaded.version, x.resolved, `${key(x)} loads ${loaded.version}`);
    assert.equal(relative(BACKEND_DIR, loaded.dir).split(sep).join('/'), x.at);
  }
});

function fixtureTree() {
  const dir = mkdtempSync(join(tmpdir(), 'rev02-glob-'));
  for (const [file, text] of [['a.txt', 'a'], ['b.json', '{}'], ['.hidden.txt', 'h'], ['nested/d.json', '{}'], ['nested/deep/c.txt', 'c'], ['ملف عربي.txt', 'ع']]) {
    mkdirSync(join(dir, dirname(file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  mkdirSync(join(dir, 'empty'));
  return dir;
}

test('REV-02: archive helpers 2.1.0 and 3.0.4 expand patterns with glob 15 as the archive code expects', (t) => {
  const excel = createRequire(req.resolve('exceljs'));
  const archiver = createRequire(excel.resolve('archiver'));
  const stream = createRequire(archiver.resolve('zip-stream'));
  const dir = fixtureTree();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sorted = (list) => [...list].sort();
  for (const [label, parent, version] of [['archiver', archiver, '2.1.0'], ['zip-stream', stream, '3.0.4']]) {
    const utils = parent('archiver-utils');
    assert.equal(createRequire(parent.resolve('archiver-utils'))('glob/package.json').version, '15.0.14', label);
    assert.equal(parent('archiver-utils/package.json').version, version, label);
    const { file } = utils;
    assert.deepEqual(sorted(file.expand({ cwd: dir }, '**/*.txt')), ['a.txt', 'nested/deep/c.txt', 'ملف عربي.txt'], `${label}: nested and non-ASCII names`);
    assert.deepEqual(sorted(file.expand({ cwd: dir, dot: true }, '*.txt')), ['.hidden.txt', 'a.txt', 'ملف عربي.txt'], `${label}: dot option`);
    assert.deepEqual(sorted(file.expand({ cwd: dir, filter: 'isFile' }, '**/*', '!nested/**')), ['a.txt', 'b.json', 'ملف عربي.txt'], `${label}: exclusion and filter`);
    assert.deepEqual(sorted(file.expand({ cwd: dir, filter: 'isDirectory' }, '**/*')), ['empty', 'nested', 'nested/deep'], `${label}: directories`);
    assert.deepEqual(file.expand({ cwd: dir }, '*.none'), [], `${label}: no match`);
    assert.deepEqual(file.expand({ cwd: dir }), [], `${label}: no pattern`);
    assert.deepEqual(file.expand({ cwd: join(dir, 'empty') }, '**/*'), [], `${label}: empty directory`);
    const mapping = file.expandMapping(['**/*.json'], 'out', { cwd: dir, filter: 'isFile', flatten: true });
    assert.deepEqual(mapping.map(m => [m.dest, m.src]).sort(), [['out/b.json', [`${dir}/b.json`]], ['out/d.json', [`${dir}/nested/d.json`]]], `${label}: mapping`);
    // The helpers the ZIP writers call on every entry, independent of glob.
    assert.equal(utils.sanitizePath('../a//b\\c.txt'), 'a/b/c.txt', label);
    assert.equal(utils.trailingSlashIt('dir'), 'dir/', label);
    assert.ok(utils.dateify('2026-03-29T01:00:00Z') instanceof Date, label);
  }
});

test('REV-02: XLSX round trip keeps Arabic text, amounts, formulas, RTL view and unique UUID rule IDs (uuid 11, unzipper 0.12)', async (t) => {
  const exceljs = req('exceljs');
  const fromExcel = createRequire(req.resolve('exceljs'));
  assert.equal(fromExcel('uuid/package.json').version, '11.1.1');
  assert.equal(fromExcel('unzipper/package.json').version, '0.12.5');
  const book = new exceljs.Workbook();
  const sheet = book.addWorksheet('مراجعة', { views: [{ rightToLeft: true }] });
  sheet.addRow(['الوصف', 'المبلغ', 'العملة']);
  const amounts = [['راتب شهري', 1234567.89, 'EUR'], ['خصم', -61.06, 'ILS'], ['بدل سكن', 0.01, 'USD']];
  for (const row of amounts) sheet.addRow(row);
  for (let r = 2; r <= 4; r++) sheet.getCell(`B${r}`).numFmt = '#,##0.00';
  sheet.getCell('B5').value = { formula: 'SUM(B2:B4)', result: 1234506.84 };
  for (const ref of ['B2:B4', 'C2:C4']) {
    sheet.addConditionalFormatting({ ref, rules: [{ type: 'dataBar', priority: 1, gradient: false, cfvo: [{ type: 'min' }, { type: 'max' }], color: { argb: 'FF0099FF' } }] });
  }
  const bytes = await book.xlsx.writeBuffer();
  // The archive written by archiver/zip-stream: every entry decompresses with a valid CRC.
  const zip = await req('jszip').loadAsync(bytes, { checkCRC32: true });
  const names = Object.keys(zip.files).filter(n => !zip.files[n].dir).sort();
  for (const name of ['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/sharedStrings.xml']) assert.ok(names.includes(name), name);
  for (const name of names) assert.ok((await zip.file(name).async('nodebuffer')).length > 0, `${name} is not empty`);
  const xml = await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(xml, /rightToLeft="1"/);
  const ids = [...xml.matchAll(/x14:cfRule[^>]+id="\{([0-9a-f-]{36})\}"/gi)].map(m => m[1]);
  assert.equal(ids.length, 2);
  assert.equal(new Set(ids).size, 2, 'each rule has its own identifier');
  const { validate, version } = fromExcel('uuid');
  for (const id of ids) assert.ok(validate(id) && version(id) === 4, id);
  assert.match(await zip.file('xl/sharedStrings.xml').async('string'), /راتب شهري/);
  // Read back through the buffered reader.
  const copy = await new exceljs.Workbook().xlsx.load(bytes);
  const back = copy.getWorksheet('مراجعة');
  assert.equal(back.views[0].rightToLeft, true);
  amounts.forEach(([label, amount, currency], i) => {
    assert.equal(back.getCell(`A${i + 2}`).value, label);
    assert.equal(back.getCell(`B${i + 2}`).value, amount);
    assert.equal(back.getCell(`B${i + 2}`).numFmt, '#,##0.00');
    assert.equal(back.getCell(`C${i + 2}`).value, currency);
  });
  assert.deepEqual(back.getCell('B5').value, { formula: 'SUM(B2:B4)', result: 1234506.84 });
  // And through the streaming reader, which is the one path that uses unzipper.
  const dir = mkdtempSync(join(tmpdir(), 'rev02-xlsx-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'review.xlsx');
  writeFileSync(path, Buffer.from(bytes));
  const rows = [];
  for await (const ws of new exceljs.stream.xlsx.WorkbookReader(path, { sharedStrings: 'cache', worksheets: 'emit' })) {
    for await (const row of ws) rows.push(row.values.slice(1, 4));
  }
  assert.deepEqual(rows.slice(1, 4), amounts);
});

test('REV-02: nest build copied the 12 locale catalogs through glob 15 unchanged', () => {
  const fromCli = createRequire(req.resolve('@nestjs/cli/package.json'));
  assert.equal(fromCli('glob/package.json').version, '15.0.14');
  const src = join(BACKEND_DIR, 'src', 'common', 'i18n', 'locales');
  const matched = fromCli('glob').sync('common/i18n/locales/**/*.json', { cwd: join(BACKEND_DIR, 'src') }).map(p => p.split(sep).join('/')).sort();
  assert.equal(matched.length, 12);
  const expected = readdirSync(src).flatMap(locale => readdirSync(join(src, locale)).map(f => `common/i18n/locales/${locale}/${f}`)).sort();
  assert.deepEqual(matched, expected);
  const nestCli = JSON.parse(readFileSync(join(BACKEND_DIR, 'nest-cli.json'), 'utf8'));
  assert.deepEqual(nestCli.compilerOptions.assets.map(a => a.include), ['common/i18n/locales/**/*.json']);
  // The asset copy (dist/common, from the glob) and the compiled import (dist/src) both match the source values.
  for (const rel of expected) {
    const want = JSON.parse(readFileSync(join(BACKEND_DIR, 'src', rel), 'utf8'));
    assert.deepEqual(JSON.parse(readFileSync(join(DIST_DIR, rel), 'utf8')), want, `asset ${rel}`);
    assert.deepEqual(JSON.parse(readFileSync(join(DIST_DIR, 'src', rel), 'utf8')), want, `import ${rel}`);
  }
});

test('REV-02: the OpenAPI YAML writer used by @nestjs/swagger round-trips a document through js-yaml 4.3.3', () => {
  const fromSwagger = createRequire(req.resolve('@nestjs/swagger'));
  assert.equal(fromSwagger('js-yaml/package.json').version, '4.3.3');
  const jsyaml = fromSwagger('js-yaml');
  const shared = { type: 'string', description: 'وصف عربي: "quoted" & <tag>' };
  const doc = {
    openapi: '3.0.0', info: { title: 'TempWorks Europe API', version: '1.0' },
    paths: { '/api/v1/reports/{id}': { get: { parameters: [{ name: 'id', in: 'path', required: true, schema: shared }], responses: { 200: { description: 'OK' } } } } },
    components: { schemas: { A: shared, B: shared, Empty: {}, Numbers: { example: [0, -1.5, 1e21, '007'] }, Multiline: { description: 'line 1\nline 2' } } },
    'x-skip': () => undefined,
  };
  // The same call and options as SwaggerModule's YAML route.
  const yaml = jsyaml.dump(doc, { skipInvalid: true, noRefs: true });
  assert.doesNotMatch(yaml, /&ref_|\*ref_/, 'noRefs writes repeated objects in full');
  const { 'x-skip': _skipped, ...json } = doc;
  assert.deepEqual(jsyaml.load(yaml), JSON.parse(JSON.stringify(json)));
});

test('REV-02: the Prisma configuration loads with effect 3.22.6', async () => {
  const fromConfig = createRequire(req.resolve('@prisma/config'));
  assert.equal(fromConfig('effect/package.json').version, '3.22.6');
  const { loadConfigFromFile } = req('@prisma/config');
  const configFile = join(BACKEND_DIR, 'prisma.config.ts');
  const { config, error } = await loadConfigFromFile({ configFile, configRoot: BACKEND_DIR });
  assert.equal(error, undefined);
  assert.equal(config.loadedFromFile, configFile);
  assert.equal(typeof config.datasource, 'object');
});

test('REV-02: Prisma loads the patched mysql2 client and promise entry points offline', () => {
  const fromPrisma = createRequire(join(BACKEND_DIR, 'node_modules/prisma/package.json'));
  const client = fromPrisma('mysql2');
  const asyncClient = fromPrisma('mysql2/promise');
  assert.equal(typeof client.createConnection, 'function');
  assert.equal(typeof asyncClient.createPool, 'function');
  assert.equal(client.format('SELECT ?, ?', [7, 'test']), "SELECT 7, 'test'");
});
