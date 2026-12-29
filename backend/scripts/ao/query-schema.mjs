import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
// Query generation only. Physical mappings and named R2 relations.
export function source() {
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
