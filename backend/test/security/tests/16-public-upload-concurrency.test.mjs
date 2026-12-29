// Phase 1.2 (REV-034) — public application upload: capability + lifecycle,
// real content type, ATOMIC per-application document limit, one photo per
// application, and no orphaned objects when a database write loses.
// Concurrency is exercised with genuinely parallel HTTP requests; the
// invariants asserted are outcome invariants (never more rows than the
// limit, rows == stored objects, exactly one photo winner), so they hold for
// every interleaving and the tests are deterministic.
import { after } from 'node:test';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { secTest, assert, assertOk, need, violation } from '../lib/harness.mjs';
import { api, multipart, payloadOf } from '../lib/http.mjs';
import { one, q, closeDb } from '../lib/db.mjs';
import { SERVER_CWD } from '../lib/paths.mjs';

after(closeDb);

const MAX_UPLOADS = 30; // PUBLIC_APPLICATION_MAX_UPLOADS default (not overridden by the runner)
const PDF = (label) => Buffer.from(`%PDF-1.4\n% secfix rev034 ${label}\n%%EOF\n`);
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

async function submit(tag) {
  const r = await api('POST', '/applicants/public/submit', { body: {
    firstName: 'Secfix', lastName: `Rev034 ${tag}`, email: `secfix-rev034-${tag}@secfix.test`, phone: '+000 0000 0034', nationality: 'Testland',
  } });
  need(r.status >= 200 && r.status < 300, `setup: public submit failed with HTTP ${r.status}`);
  const p = payloadOf(r);
  need(p?.id && p?.uploadToken, 'setup: submit response carries no upload capability');
  return p;
}
function docUpload(app, label, { type = 'application/pdf', content = PDF(label), name = `${label}.pdf` } = {}) {
  const m = multipart({ entityId: app.id, uploadToken: app.uploadToken, name: `SECFIX rev034 ${label}`, documentTypeName: 'Passport' },
    { field: 'file', name, type, content });
  // The per-application limit answers 429 DOCUMENT.PUBLIC_UPLOAD_LIMIT: that is
  // the behaviour under test, not throttling (no retry, not INFRA).
  return api('POST', '/documents/public/upload', { raw: m.raw, headers: m.headers, app429Code: 'DOCUMENT.PUBLIC_UPLOAD_LIMIT' });
}
function photoUpload(app, content = PNG, type = 'image/png') {
  const m = multipart({ entityId: app.id, uploadToken: app.uploadToken, name: 'Profile Photo', documentTypeName: 'Profile Photo' },
    { field: 'file', name: 'photo.png', type, content });
  return api('POST', '/documents/public/upload', { raw: m.raw, headers: m.headers });
}
function filesUnder(...parts) {
  const dir = join(SERVER_CWD, 'uploads', ...parts);
  if (!existsSync(dir)) return 0;
  let n = 0;
  const walk = (d) => { for (const e of readdirSync(d)) { const p = join(d, e); statSync(p).isDirectory() ? walk(p) : n++; } };
  walk(dir);
  return n;
}
const docRows = async (id) => (await one(`SELECT count(*)::int n FROM documents WHERE "entityType" = 'APPLICANT' AND "entityId" = $1`, [id])).n;
const ok = (r) => r.status >= 200 && r.status < 300;

secTest('REV034-CONCURRENT-LIMIT-01', { area: 'documents', sec: ['SEC-15'], title: 'parallel public uploads never exceed the per-application limit and leave no orphaned objects' }, async (ctx) => {
  const app = await submit('limit');
  const N = MAX_UPLOADS + 8;
  const results = await Promise.all(Array.from({ length: N }, (_, i) => docUpload(app, `limit-${i}`)));
  const accepted = results.filter(ok).length;
  const limited = results.filter((r) => r.status === 429).length;
  const rows = await docRows(app.id);
  const objects = filesUnder('documents', 'APPLICANT', app.id);
  ctx.note(`accepted ${accepted}, limited ${limited}, other ${N - accepted - limited}; rows ${rows}; objects ${objects}`);
  violation('PUBLIC_UPLOAD_LIMIT_ATOMIC', rows <= MAX_UPLOADS, `limit exceeded under concurrency: ${rows} rows > ${MAX_UPLOADS}`);
  violation('PUBLIC_UPLOAD_LIMIT_ATOMIC', accepted === rows, `accepted responses (${accepted}) disagree with rows (${rows})`);
  violation('NO_ORPHANED_OBJECTS', objects === rows, `stored objects (${objects}) != document rows (${rows})`);
  assert.equal(accepted + limited, N, 'every request is either accepted or limited (no 5xx)');
  assert.equal(rows, MAX_UPLOADS, 'the limit is reached exactly');
  // One more, sequentially: refused, nothing written.
  const late = await docUpload(app, 'limit-late');
  assert.equal(late.status, 429);
  assert.equal(await docRows(app.id), MAX_UPLOADS);
  assert.equal(filesUnder('documents', 'APPLICANT', app.id), MAX_UPLOADS);
});

secTest('REV034-PHOTO-ONCE-01', { area: 'documents', sec: ['SEC-15'], title: 'parallel public photo uploads: exactly one sets the photo, losers leave no object, no replacement afterwards' }, async (ctx) => {
  const app = await submit('photo');
  const results = await Promise.all(Array.from({ length: 5 }, () => photoUpload(app)));
  const winners = results.filter(ok).length;
  const conflicts = results.filter((r) => r.status === 409).length;
  const objects = filesUnder('applicants', app.id, 'photos');
  ctx.note(`winners ${winners}, conflicts ${conflicts}, objects ${objects}`);
  violation('PUBLIC_PHOTO_BOUNDED', winners === 1, `${winners} photo uploads succeeded`);
  violation('NO_ORPHANED_OBJECTS', objects === 1, `${objects} photo objects stored for one photo`);
  assert.equal(winners + conflicts, 5, 'losers answer 409');
  const before = await one(`SELECT "photoUrl" FROM applicants WHERE id = $1`, [app.id]);
  need(before?.photoUrl, 'photo not set');
  const again = await photoUpload(app);
  assert.equal(again.status, 409, 'replacement through the public capability');
  const afterRow = await one(`SELECT "photoUrl" FROM applicants WHERE id = $1`, [app.id]);
  assert.equal(afterRow.photoUrl, before.photoUrl, 'photo replaced');
  assert.equal(filesUnder('applicants', app.id, 'photos'), 1, 'historical photo object kept, no new one');
  // The response never carries the locator (BD-47).
  assert.ok(!JSON.stringify(results.find(ok)?.body ?? {}).includes('/uploads/'), 'photo locator in the upload response');
});

secTest('REV034-CONTENT-TYPE-01', { area: 'documents', sec: ['SEC-15'], title: 'public uploads are checked by content (magic bytes), not by the declared type' }, async () => {
  const app = await submit('content');
  const fakePdf = await docUpload(app, 'fake-pdf', { content: Buffer.from('<html><script>x</script></html>') });
  assert.equal(fakePdf.status, 400, `HTML declared as PDF: HTTP ${fakePdf.status}`);
  assert.equal(fakePdf.body?.code, 'DOCUMENT.CONTENT_TYPE_MISMATCH');
  const pngAsPdf = await docUpload(app, 'png-as-pdf', { content: PNG });
  assert.equal(pngAsPdf.status, 400, 'PNG declared as PDF');
  const fakePhoto = await photoUpload(app, Buffer.from('%PDF-1.4 not an image'), 'image/png');
  assert.equal(fakePhoto.status, 400, 'PDF declared as a photo');
  violation('PUBLIC_UPLOAD_CONTENT_CHECKED', (await docRows(app.id)) === 0 && filesUnder('documents', 'APPLICANT', app.id) === 0, 'a mismatched upload was stored');
  const row = await one(`SELECT "photoUrl" FROM applicants WHERE id = $1`, [app.id]);
  assert.equal(row.photoUrl, null, 'mismatched photo stored');
  assert.equal(filesUnder('applicants', app.id, 'photos'), 0);
  // Positive controls: a real PDF and a real PNG are accepted.
  assertOk(await docUpload(app, 'real-pdf'), 'real PDF');
  assertOk(await photoUpload(app), 'real PNG photo');
});

secTest('REV034-LIFECYCLE-01', { area: 'documents', sec: ['SEC-15'], title: 'the capability stops working once the application leaves the public-submission lifecycle' }, async () => {
  const app = await submit('lifecycle');
  assertOk(await docUpload(app, 'lc-before'), 'upload while NEW');
  await q(`UPDATE applicants SET status = 'SCREENING' WHERE id = $1`, [app.id]);
  const r = await docUpload(app, 'lc-after');
  violation('PUBLIC_UPLOAD_LIFECYCLE', r.status === 404, `upload after screening started: HTTP ${r.status}`);
  const p = await photoUpload(app);
  violation('PUBLIC_UPLOAD_LIFECYCLE', p.status === 404, `photo after screening started: HTTP ${p.status}`);
  assert.equal(await docRows(app.id), 1);
  assert.equal(filesUnder('documents', 'APPLICANT', app.id), 1, 'an object was stored for a refused upload');
  await q(`UPDATE applicants SET "deletedAt" = now(), status = 'NEW' WHERE id = $1`, [app.id]);
  const d = await docUpload(app, 'lc-deleted');
  violation('PUBLIC_UPLOAD_LIFECYCLE', d.status === 404, `upload to a deleted application: HTTP ${d.status}`);
});
