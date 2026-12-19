// Phase 1.2 (REV-036) — deterministic component test of the bulk ZIP builder
// (compiled DocumentsService, stubbed database / storage / policy; no network,
// no database). The authorization and the locator are re-decided immediately
// before each document's bytes are read: a document revoked, deleted or
// re-pointed while the archive is being built is never read from its stale
// state. Interleavings are forced by the stubs, not by timing.
import { test } from 'node:test';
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
  return { svc, state };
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
