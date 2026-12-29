// Phase 1.3 (REV-040) — component test of the confidential-response
// sanitiser (compiled module; no network, no database). Alternate response
// shapes: arrays of locator strings, locators embedded in free text and in
// serialised audit JSON, unknown / historical storage hosts, bare keys, deep
// nesting past the recursion limit, error payloads and public-logo fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { BACKEND_DIR } from '../lib/paths.mjs';

const req = createRequire(join(BACKEND_DIR, 'package.json'));
const {
  sanitizeLocators, redactConfidentialLocatorsInText, isConfidentialLocator, sanitizeExportRows,
} = req(join(BACKEND_DIR, 'dist', 'src', 'common', 'storage', 'confidential-locators.js'));

const BASE = 'https://cdn.example-storage.test';
const bases = [BASE];
const DOC = '/uploads/documents/0b3f6a52-6f41-4d0e-9a51-1a2b3c4d5e6f.pdf';
const PHOTO = '/uploads/employees/e1/photos/p.jpg';
const LOGO = '/uploads/agencies/a1/logos/tenant-a.png';
const json = (v) => JSON.stringify(v);

test('named fields become flags; DB-shaped rows keep their other fields', () => {
  const out = sanitizeLocators({ id: 'd1', name: 'Passport', fileUrl: DOC, photoUrl: null }, bases);
  assert.deepEqual(out, { id: 'd1', name: 'Passport', hasFile: true, hasPhoto: false });
});

test('arrays of locator strings: confidential elements are dropped, others kept', () => {
  const out = sanitizeLocators({ files: [DOC, 'plain text', `${BASE}/documents/x.pdf`, LOGO] }, bases);
  assert.deepEqual(out.files, ['plain text', LOGO]);
});

test('locators embedded in free text are replaced by [file]; public logos and non-storage URLs stay', () => {
  const text = `Uploaded ${DOC}, see also ${BASE}/vehicles/v1/reg.pdf. Logo ${LOGO} and https://example.org/page.`;
  const out = redactConfidentialLocatorsInText(text, bases);
  assert.ok(!out.includes('documents/0b3f') && !out.includes('vehicles/v1'), out);
  assert.ok(out.includes(LOGO) && out.includes('https://example.org/page'), out);
  assert.ok(out.includes('[file],') && out.includes('[file].'), 'sentence punctuation kept');
});

test('audit records: serialised JSON strings and nested change sets are redacted', () => {
  const audit = { action: 'UPDATE', details: JSON.stringify({ changes: { photoUrl: PHOTO, fileUrl: DOC } }), oldValues: { avatarUrl: PHOTO, nested: { url: DOC } } };
  const out = sanitizeLocators(audit, bases);
  assert.ok(!json(out).includes('photos/p.jpg') && !json(out).includes('0b3f6a52'), json(out));
  assert.equal(out.oldValues.hasAvatar, true);
  assert.equal(out.oldValues.nested.hasFile, true);
});

test('historical / unknown provider buckets and bare keys are recognised (fail closed)', () => {
  for (const v of [
    'https://old-bucket.fra1.digitaloceanspaces.com/documents/a.pdf',
    'https://old-bucket.fra1.cdn.digitaloceanspaces.com/employees/e1/photos/p.jpg',
    'https://s3.eu-central-1.amazonaws.com/legacy-bucket/documents/a.pdf',
    'documents/0b3f6a52.pdf',
    'uploads/documents/a.pdf',
  ]) assert.equal(isConfidentialLocator(v, bases), true, v);
  assert.equal(isConfidentialLocator('https://old-bucket.fra1.digitaloceanspaces.com/agencies/a1/logos/t.png', bases), false, 'public logo on a provider host');
  assert.equal(isConfidentialLocator('https://example.org/documents/a.pdf', bases), false, 'non-storage host');
});

test('beyond the recursion limit a subtree with a locator is never returned unsanitised', () => {
  let deep = { fileUrl: DOC, text: `x ${DOC}` };
  for (let i = 0; i < 60; i++) deep = { child: deep };
  const out = sanitizeLocators({ root: deep }, bases);
  assert.ok(!json(out).includes('0b3f6a52'), 'confidential locator survived past the depth limit');
  let clean = { v: 'plain' };
  for (let i = 0; i < 60; i++) clean = { child: clean };
  assert.ok(json(sanitizeLocators({ root: clean }, bases)).includes('plain'), 'locator-free deep data is kept');
});

test('a public-logo field holding a confidential locator is removed; a real logo is kept', () => {
  assert.deepEqual(sanitizeLocators({ name: 'A', logoUrl: LOGO }, bases), { name: 'A', logoUrl: LOGO });
  const out = sanitizeLocators({ name: 'A', logoUrl: DOC }, bases);
  assert.ok(!('logoUrl' in out) && out.hasLogo === true, json(out));
});

test('error payloads: params and messages', () => {
  const body = { statusCode: 404, code: 'X', message: `missing ${DOC}`, params: { path: PHOTO, list: [DOC] }, path: '/api/v1/documents/1' };
  const out = sanitizeLocators(body, bases);
  assert.ok(!json(out).includes('0b3f6a52') && !json(out).includes('photos/p.jpg'), json(out));
  assert.equal(out.path, '/api/v1/documents/1', 'request path kept');
});

test('export rows: cells follow the response rule', () => {
  const rows = sanitizeExportRows([{ name: 'n', fileUrl: DOC, note: `see ${DOC}` }]);
  assert.ok(!json(rows).includes('0b3f6a52'), json(rows));
});

test('Dates, numbers, booleans and null are untouched', () => {
  const d = new Date(0);
  const out = sanitizeLocators({ d, n: 1, b: true, z: null }, bases);
  assert.equal(out.d, d);
  assert.deepEqual({ n: out.n, b: out.b, z: out.z }, { n: 1, b: true, z: null });
});
