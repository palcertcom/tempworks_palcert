// Phase 1.2 (REV-036) — deterministic component test of the bulk ZIP builder
// (compiled DocumentsService, stubbed database / storage / policy; no network,
// no database). The authorization and the locator are re-decided immediately
// before each document's bytes are read: a document revoked, deleted or
// re-pointed while the archive is being built is never read from its stale
// state. Interleavings are forced by the stubs, not by timing.
import { test } from 'node:test';
import { Readable } from 'node:stream';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { BACKEND_DIR } from '../lib/paths.mjs';
import { readZip } from '../lib/zip.mjs';

const req = createRequire(join(BACKEND_DIR, 'package.json'));
const { DocumentsService } = req(join(BACKEND_DIR, 'dist', 'src', 'documents', 'documents.service.js'));
const { NotFoundException, ForbiddenException } = req('@nestjs/common');

function harness({ onRead }) {
  // Database state as the first pass sees it.
  const rows = {
    d1: { id: 'd1', entityType: 'EMPLOYEE', entityId: 'e1', fileUrl: 'documents/old-d1.pdf', name: 'one', docId: 'DOC-1', fileSize: 10, documentType: { name: 'Passport' } },
    d2: { id: 'd2', entityType: 'EMPLOYEE', entityId: 'e1', fileUrl: 'documents/d2.pdf', name: 'two', docId: 'DOC-2', fileSize: 10, documentType: { name: 'Passport' } },
    d3: { id: 'd3', entityType: 'EMPLOYEE', entityId: 'e1', fileUrl: 'documents/d3.pdf', name: 'three', docId: 'DOC-3', fileSize: 10, documentType: { name: 'Passport' } },
  };
  const state = { revoked: new Set(), deleted: new Set(), locator: { d1: 'documents/new-d1.pdf' }, reads: [] };
  const prisma = {
    document: {
      findMany: async ({ where }) => Object.values(rows).filter((r) => where.id.in.includes(r.id)).map((r) => ({ ...r })),
      findFirst: async ({ where }) => {
        if (state.deleted.has(where.id)) return null;
        return { fileUrl: state.locator[where.id] ?? rows[where.id].fileUrl };
      },
    },
  };
  const storage = {
    readStoredFile: async (locator) => {
      state.reads.push(locator);
      onRead?.(locator, state);
      return Buffer.from(`content of ${locator}`);
    },
  };
  const svc = new DocumentsService(prisma, null, null, storage, null, null);
  svc.access = {
    authorize: async (_caller, id) => {
      if (state.deleted.has(id)) throw new NotFoundException();
      if (state.revoked.has(id)) throw new ForbiddenException();
      return { doc: { id }, owner: { exists: true } };
    },
  };
  svc.resolveEntityName = async () => 'Employee One';
  return { svc, state, rows };
}

const caller = { kind: 'user', userId: 'u-selftest', role: 'HR Manager', tenantId: 't1' };

test('REV-036: revocation and deletion during the build are honoured before each read', async () => {
  const { svc, state } = harness({
    onRead: (locator, s) => { if (locator.includes('d1')) { s.revoked.add('d2'); s.deleted.add('d3'); } },
  });
  const zip = readZip(await svc.createBulkDownloadArchive(['d1', 'd2', 'd3'], caller));
  assert.deepEqual(state.reads, ['documents/new-d1.pdf'], 'only the still-authorised document is read');
  assert.equal(zip.length, 1);
  assert.ok(zip[0].data.toString().includes('new-d1'));
});

test('REV-036: a re-pointed document is read from its current locator, never the stale one', async () => {
  const { svc, state } = harness({});
  await svc.createBulkDownloadArchive(['d1'], caller);
  assert.ok(!state.reads.includes('documents/old-d1.pdf'), 'stale locator read');
  assert.deepEqual(state.reads, ['documents/new-d1.pdf']);
});

test('REV-036: cancellation stops before the next read', async () => {
  const ac = new AbortController();
  const { svc, state } = harness({ onRead: () => ac.abort() });
  await assert.rejects(svc.createBulkDownloadArchive(['d1', 'd2', 'd3'], caller, ac.signal), (e) => e?.getStatus?.() === 499);
  assert.equal(state.reads.length, 1, 'no read after cancellation');
});

test('REV-036: the per-user and per-instance slots are released after a failure', async () => {
  const ac = new AbortController();
  const { svc } = harness({ onRead: () => ac.abort() });
  await assert.rejects(svc.createBulkDownloadArchive(['d1', 'd2'], caller, ac.signal));
  const { svc: again } = harness({});
  const zip = readZip(await again.createBulkDownloadArchive(['d2'], caller));
  assert.equal(zip.length, 1);
});

test('BD-14: ZIP entries keep exact bytes, distinct names and no extra directory records', async () => {
  const { svc, rows } = harness({});
  rows.d2.docId = rows.d1.docId;
  rows.d3.documentType.name = 'وثيقة';
  const zip = readZip(await svc.createBulkDownloadArchive(['d1', 'd2', 'd3', 'd1'], caller));
  assert.deepEqual(zip.map(e => [e.name, e.data]), [
    ['Employee_One/Passport/DOC-1.pdf', Buffer.from('content of documents/new-d1.pdf')],
    ['Employee_One/Passport/DOC-1_2.pdf', Buffer.from('content of documents/d2.pdf')],
    ['Employee_One/Documents/DOC-3.pdf', Buffer.from('content of documents/d3.pdf')],
  ]);
  assert.deepEqual(readZip(await svc.createBulkDownloadArchive([], caller)), []);
});

test('BD-14: compression retains the user slot and checks cancellation before returning', async (t) => {
  const { svc } = harness({});
  const ac = new AbortController();
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const generate = t.mock.method(req('jszip').prototype, 'generateAsync', () => {
    started.resolve();
    return finish.promise;
  }, { times: 1 });
  const first = svc.createBulkDownloadArchive(['d1'], caller, ac.signal);
  await Promise.race([started.promise, first.then(() => assert.fail('returned before compression'))]);
  try {
    await assert.rejects(svc.createBulkDownloadArchive(['d2'], caller), e => e.getStatus() === 429);
    ac.abort();
  } finally {
    generate.mock.restore();
    finish.resolve(Buffer.alloc(0));
  }
  await assert.rejects(first, e => e.getStatus() === 499);
  assert.equal(readZip(await svc.createBulkDownloadArchive(['d2'], caller)).length, 1);
});

test('BD-14: Nest multipart buffers in memory and enforces the MIME and size limits', async () => {
  const { memoryUpload } = req(join(BACKEND_DIR, 'dist', 'src', 'common', 'storage', 'multer.config.js'));
  const { FileInterceptor } = req('@nestjs/platform-express');
  const { firstValueFrom, of } = req('rxjs');
  const Upload = FileInterceptor('file', memoryUpload({ maxBytes: 8, mimeTypes: ['application/pdf'] }));
  const upload = new Upload({ storage: { _handleFile() { assert.fail('unexpected module storage'); } } });
  async function send(type, data) {
    const body = Buffer.from(`--fixture\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\nContent-Type: ${type}\r\n\r\n${data}\r\n--fixture--\r\n`);
    const request = Readable.from([body]);
    request.headers = { 'content-type': 'multipart/form-data; boundary=fixture', 'content-length': String(body.length) };
    const context = { switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) }) };
    return firstValueFrom(await upload.intercept(context, { handle: () => of(request.file) }));
  }
  const file = await send('application/pdf', 'bytes');
  assert.deepEqual(file.buffer, Buffer.from('bytes'));
  assert.equal(file.path, undefined);
  await assert.rejects(send('text/plain', 'bytes'), e => e.getStatus() === 400);
  await assert.rejects(send('application/pdf', '123456789'), e => e.getStatus() === 413);
});
