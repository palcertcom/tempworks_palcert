// Phase 2 Package E (REV-048) — self-test of the unsafe-mutation-body guard
// (scripts/ci/mutation-body-guard.mjs): it must recognise every unvalidated
// body shape, accept class DTOs and single primitive fields, flag new and
// stale inventory entries, and pass on the current tree with the inventory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BACKEND_DIR } from '../lib/paths.mjs';

const G = await import(pathToFileURL(join(BACKEND_DIR, 'scripts', 'ci', 'mutation-body-guard.mjs')).href);

const DTO = { file: 'src/x/dto.ts', text: 'export class CreateXDto { a!: string }\nexport interface XShape { a: string }\nexport type XAlias = { a: string };' };
const CTRL = { file: 'src/x/x.controller.ts', text: `
import { Controller, Post, Patch, Put, Delete, Get, Body } from '@nestjs/common';
@Controller('x')
export class XController {
  @Post() safe(@Body() dto: CreateXDto) {}
  @Post('a') anyBody(@Body() dto: any) {}
  @Post('b') untyped(@Body() dto) {}
  @Patch('c') partial(@Body() dto: Partial<CreateXDto>) {}
  @Patch('d') inline(@Body() body: { name: string }) {}
  @Put('e') inter(@Body() dto: CreateXDto & { tier?: string }) {}
  @Put('f') record(@Body() data: Record<string, any>) {}
  @Delete('g') iface(@Body() dto: XShape) {}
  @Delete('h') alias(@Body() dto: XAlias) {}
  @Post('i') field(@Body('reason') reason: string) {}
  @Post('j') fieldIds(@Body('ids') ids: string[]) {}
  @Post('k') fieldObj(@Body('payload') payload: { a: string }) {}
  @Post('l') arr(@Body() rows: CreateXDto[]) {}
  @Get('m') readOnly(@Body() dto: any) {}
}` };

const scan = () => G.scanSources([CTRL], G.collectClassNames([DTO, CTRL]));
const byMethod = () => Object.fromEntries(scan().map((f) => [f.method, f]));

test('class DTOs and single primitive fields are accepted', () => {
  const m = byMethod();
  assert.equal(m.safe.kind, 'SAFE');
  assert.equal(m.field.kind, 'FIELD');
  assert.equal(m.fieldIds.kind, 'FIELD');
});

test('every unvalidated body shape is flagged', () => {
  const m = byMethod();
  for (const k of ['anyBody', 'untyped', 'partial', 'inline', 'inter', 'record', 'iface', 'alias', 'fieldObj', 'arr']) {
    assert.equal(m[k]?.kind, 'UNSAFE', k);
  }
  assert.equal(m.readOnly, undefined, 'GET routes are not mutation routes');
  assert.equal(m.inter.http, 'PUT');
});

test('new unsafe bodies, stale entries and missing reasons fail', () => {
  const f = scan();
  const unsafe = f.filter((x) => x.kind === 'UNSAFE');
  const inv = unsafe.map((x) => ({ file: x.file, controller: x.controller, method: x.method, param: x.param, reason: 'synthetic inventory entry' }));
  const ok = G.evaluate(f, inv);
  assert.equal(ok.newUnsafe.length + ok.stale.length + ok.missingReason.length, 0, 'complete inventory passes');
  const missing = G.evaluate(f, inv.slice(1));
  assert.equal(missing.newUnsafe.length, 1, 'an uninventoried unsafe body fails');
  const stale = G.evaluate(f, [...inv, { file: 'src/x/x.controller.ts', controller: 'XController', method: 'gone', param: 'dto', reason: 'removed route entry' }]);
  assert.deepEqual(stale.stale, ['src/x/x.controller.ts#XController.gone(dto)'], 'a stale entry fails');
  const noReason = G.evaluate(f, inv.map((e, i) => (i === 0 ? { ...e, reason: '' } : e)));
  assert.equal(noReason.missingReason.length, 1, 'an entry without a reason fails');
});

test('Phase 7A (E3): an entry needs a passing review that names declared tests', () => {
  const f = scan();
  const unsafe = f.filter((x) => x.kind === 'UNSAFE');
  const review = { status: G.REVIEW_PASSED, validation: 'typed in the service', authorization: 'role + permission', tests: ['T-1'] };
  const inv = unsafe.map((x) => ({ file: x.file, controller: x.controller, method: x.method, param: x.param, reason: 'synthetic inventory entry', phase7a: review }));
  const testIds = new Set(['T-1']);
  assert.deepEqual(G.evaluate(f, inv, { requireReview: true, testIds }).reviewFailures, [], 'complete reviews pass');
  const bad = (patch) => G.evaluate(f, inv.map((e, i) => (i === 0 ? { ...e, phase7a: patch(e.phase7a) } : e)), { requireReview: true, testIds }).reviewFailures;
  assert.equal(bad(() => undefined).length, 1, 'no review fails');
  assert.match(bad((r) => ({ ...r, status: 'UNSAFE' }))[0].problems.join(), /status/, 'an UNSAFE status fails');
  assert.match(bad((r) => ({ ...r, tests: [] }))[0].problems.join(), /no tests/, 'a review without tests fails');
  assert.match(bad((r) => ({ ...r, tests: ['T-404'] }))[0].problems.join(), /T-404 is not in the suite manifest/, 'an undeclared test fails');
  assert.match(bad((r) => ({ ...r, authorization: '' }))[0].problems.join(), /authorization/, 'missing authorization evidence fails');
  assert.deepEqual(G.evaluate(f, inv.map((e) => ({ ...e, phase7a: undefined }))).reviewFailures, [], 'the review rule applies only when required');
});

test('the current tree passes with the committed inventory', async () => {
  const { findings, controllers } = G.loadRepo();
  assert.ok(controllers >= 30, `controllers scanned: ${controllers}`);
  const r = G.evaluate(findings, G.loadInventory(), { requireReview: true, testIds: await G.loadManifestTestIds() });
  assert.deepEqual(r.newUnsafe.map(G.keyOf), [], 'new unvalidated mutation bodies');
  assert.deepEqual(r.stale, [], 'stale inventory entries');
  assert.deepEqual(r.missingReason, [], 'inventory entries without a reason');
  assert.deepEqual(r.reviewFailures, [], 'inventory entries without a passing Phase 7A review');
});
