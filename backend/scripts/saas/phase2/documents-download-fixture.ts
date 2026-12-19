// Both download harnesses use the Phase 2.20 fictional owners and documents.
// Read the real seeded HR role. A missing grant must fail the service calls.
import { Client } from 'pg';
import { deepStrictEqual } from 'node:assert';
import JSZip = require('jszip');
import { documentPrincipal } from '../../../src/documents/document-access.policy';
import { TenantContext } from '../../../src/saas/context/als';
import { harnessDocumentCaller } from '../harness-document-caller';

export async function downloadFixture(url: string) {
  if (url !== process.env.DATABASE_URL) throw new Error('Use the same fixture URL as the classified Prisma connection');
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const { rows } = await db.query<{ id: string }>(
      "SELECT id FROM roles WHERE name = 'HR Manager' AND \"deletedAt\" IS NULL",
    );
    if (rows.length !== 1) throw new Error('Seed the canonical HR Manager role before running the download harness');
    const tA = '11111111-1111-1111-1111-111111111111';
    const tB = '22222222-2222-2222-2222-222222222222';
    const docs = await db.query(
      `SELECT id FROM documents WHERE "deletedAt" IS NULL AND
       (("tenantId" = $1 AND id IN ('00000000-0000-0000-0000-0000000dc001', '00000000-0000-0000-0000-0000000dc002'))
       OR ("tenantId" = $2 AND id IN ('00000000-0000-0000-0000-0000000dc101', '00000000-0000-0000-0000-0000000dc102')))`,
      [tA, tB],
    );
    if (docs.rowCount !== 4) throw new Error('Missing Phase 2.20 two-tenant document fixture');
    function caller() {
      // Two concurrent tenants need independent users under the per-user ZIP limit.
      const user = TenantContext.optional()?.id === tB ? '00000000-0000-4000-8000-0000000bb001' : undefined;
      return documentPrincipal({ ...harnessDocumentCaller(user).raw, roleId: rows[0].id });
    }
    return { tA, tB, caller };
  } finally {
    await db.end();
  }
}

export function downloadStorage(counters: { downloads: number }) {
  return {
    async readStoredFile(locator: string) {
      counters.downloads++;
      return Buffer.from(`stub-bytes-for-${locator}`);
    },
  };
}

// Verify the actual bytes for both tenants, even when their file counts match.
export async function archiveNames(buf: Buffer, ...tenants: ('a' | 'b')[]) {
  const zip = await JSZip.loadAsync(buf, { checkCRC32: true });
  const contents = await Promise.all(Object.values(zip.files).map(entry => entry.async('string')));
  const expected = tenants.flatMap(tenant => ['passport', 'visa'].map(
    type => `stub-bytes-for-https://files.test/${tenant}/${type}.pdf`,
  ));
  deepStrictEqual(contents.sort(), expected.sort(), 'unexpected archive contents');
  return Object.keys(zip.files);
}
