// Query-generation input only. Never migrate this logical relation graph.
// Reuse R2's named includes and take scalar and table mappings from the
// verified physical projection. There is no DDL generation or db push.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const require = createRequire(import.meta.url);
import { source } from '../../scripts/ao/query-schema.mjs';
export async function withR2Client(run) {
  const { text, seen } = source(),
    dir = mkdtempSync(join(process.cwd(), '.ao-app-'));
  try {
    const digest = createHash('sha256').update(text).digest('hex');
    // Fail before generating if a field, mapping or logical relation changes.
    assert.equal(seen, 1236);
    assert.equal(digest, '5a614e1c1fb7ccf817c16ea05f8753069f6e3d04e5899cf562dd0bd6ab59573d');
    const path = join(dir, 'read.prisma');
    writeFileSync(path, text);
    execFileSync('node_modules/.bin/prisma', ['generate', '--schema', path], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, CHECKPOINT_DISABLE: '1' },
      stdio: 'pipe',
    });
    const { PrismaClient, Prisma } = require(join(dir, 'read-client'));
    assert.equal(Prisma.dmmf.datamodel.models.length, 94);
    return await run(
      PrismaClient,
      Prisma.dmmf.datamodel.models,
      {
        scalarFields: seen,
        models: 94,
        digest,
      },
      dir,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
