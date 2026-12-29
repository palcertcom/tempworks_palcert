// BD-14. Exercise the APIs used across the major dependency boundaries.
// No server, database, credentials from the environment or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { BACKEND_DIR, DIST_DIR, backendRequire as req } from '../lib/paths.mjs';

test('BD-14: JWT duration validation retains string semantics and rejects invalid configuration', () => {
  const { loadAuthConfig, SECRET_VARIABLES, AuthConfigError } = req(join(DIST_DIR, 'src/auth/auth-config.js'));
  const { JwtService } = req('@nestjs/jwt');
  const secrets = Object.fromEntries(Object.values(SECRET_VARIABLES).map(key => [key, randomBytes(32).toString('hex')]));
  const defaults = loadAuthConfig(secrets);
  assert.equal(defaults.accessExpiresIn, '15m');
  assert.equal(defaults.refreshExpiresIn, '7d');
  const jwt = new JwtService({ secret: defaults.accessSecret });
  for (const [value, seconds] of [['15m', 900], ['7d', 604800], ['3600', 3], ['5000ms', 5]]) {
    const config = loadAuthConfig({ ...secrets, JWT_ACCESS_EXPIRES_IN: value });
    const token = jwt.sign({ sub: 'fixture' }, { expiresIn: config.accessExpiresIn });
    const claims = jwt.decode(token);
    assert.equal(claims.exp - claims.iat, seconds);
  }
  for (const key of ['JWT_ACCESS_EXPIRES_IN', 'JWT_REFRESH_EXPIRES_IN']) {
    assert.throws(() => loadAuthConfig({ ...secrets, [key]: '0h' }), AuthConfigError);
  }
});

test('BD-14: disabled diagnostics reject both named routes and the wildcard fallback', () => {
  const { SaasDiagnosticsController } = req(join(DIST_DIR, 'src/saas/tenancy/diagnostics.controller.js'));
  const controller = new SaasDiagnosticsController({ multiTenantEnabled: () => false });
  for (const route of ['context', 'flags_', 'resolution', 'catchProduction']) {
    assert.throws(() => controller[route]({}), e => e.getStatus() === 404);
  }
});

test('BD-14: both archive helpers support sync pattern expansion and exclusions', () => {
  const excel = createRequire(req.resolve('exceljs'));
  const archiver = createRequire(excel.resolve('archiver'));
  const stream = createRequire(archiver.resolve('zip-stream'));
  for (const parent of [archiver, stream]) {
    const { file } = parent('archiver-utils');
    assert.deepEqual(file.expand({ cwd: BACKEND_DIR }, 'package*.json', '!package-lock.json'), ['package.json']);
  }
});

test('BD-14: XLSX preserves amounts, formulas, Arabic labels and UUID-backed formatting', async () => {
  const { Workbook } = req('exceljs');
  const book = new Workbook();
  const sheet = book.addWorksheet('Review');
  sheet.addRow(['مراجعة مالية', 12.75]);
  sheet.addRow(['Adjustment', -1.25]);
  sheet.getCell('B1').numFmt = '#,##0.00';
  sheet.getCell('B3').value = { formula: 'SUM(B1:B2)', result: 11.5 };
  sheet.addConditionalFormatting({
    ref: 'B1:B2',
    rules: [{ type: 'dataBar', priority: 1, gradient: false, cfvo: [{ type: 'min' }, { type: 'max' }], color: { argb: 'FF0099FF' } }],
  });
  const bytes = await book.xlsx.writeBuffer();
  const zip = await req('jszip').loadAsync(bytes, { checkCRC32: true });
  const xml = await zip.file('xl/worksheets/sheet1.xml').async('string');
  assert.match(xml, /x14:cfRule[^>]+id="\{[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\}"/i);
  const copy = await new Workbook().xlsx.load(bytes);
  const review = copy.getWorksheet('Review');
  assert.equal(review.getCell('A1').value, 'مراجعة مالية');
  assert.equal(review.getCell('B1').numFmt, '#,##0.00');
  assert.equal(review.getCell('B1').value, 12.75);
  assert.equal(review.getCell('B2').value, -1.25);
  assert.deepEqual(review.getCell('B3').value, { formula: 'SUM(B1:B2)', result: 11.5 });
});
