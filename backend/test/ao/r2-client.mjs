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
function source() {
  const app = readFileSync('prisma/schema.prisma', 'utf8');
  const native = readFileSync('prisma/release/ao/application.prisma', 'utf8');
  const models = /^model (\w+) \{([\s\S]*?)^}/gm;
  const baseline = new Map(Array.from(native.matchAll(models), (m) => [m[1], m[2]]));
  const skip = new Set([
    'EmploymentContract.terminationDocument',
    'EmploymentContract.terminationDocumentId',
    'Document.terminatedContract',
    'ProfileNote.isPrivate',
  ]);
  let seen = 0;
  const text = app
    .replace(
      'generator client {',
      'generator client {\n  previewFeatures = ["partialIndexes"]\n  output = "./read-client"',
    )
    .replace(models, (_, name, body) => {
      const table = baseline.get(name);
      assert.ok(table, name);
      assert.equal(body.match(/@@map\("[^"]+"\)/)?.[0], table.match(/@@map\("[^"]+"\)/)?.[0], name);
      const fields = new Map(
        table
          .split('\n')
          .map((s) => s.trim())
          .filter((s) => /^\w/.test(s))
          .map((f) => [f.split(/\s+/)[0], f]),
      );
      return (
        'model ' +
        name +
        ' {' +
        body
          .split('\n')
          .map((line) => {
            const m = /^\s*(\w+)\s+(\w+)/.exec(line);
            if (!m) return line;
            const [, field, type] = m;
            if (skip.delete(name + '.' + field)) return '';
            if (baseline.has(type))
              return name === 'ProfileNoteReminder' && field === 'note'
                ? line.replace(/ProfileNote\s/, 'ProfileNote? ')
                : line;
            const physical = fields.get(field);
            assert.ok(physical, name + '.' + field);
            seen++;
            return '  ' + physical.replace(/\s+@relation\(.*/, '');
          })
          .join('\n') +
        '}'
      );
    });
  assert.equal(skip.size, 0);
  return { text, seen };
}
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
