// Only runs after compilation. Neither generation step opens a database.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { source } from './query-schema.mjs';
const sha = (data) => createHash('sha256').update(data).digest('hex');
const { text, seen } = source();
assert.equal(seen, 1236);
assert.equal(sha(text), '5a614e1c1fb7ccf817c16ea05f8753069f6e3d04e5899cf562dd0bd6ab59573d');
const dir = 'dist/ao-clients';
mkdirSync(dir, { recursive: true });
const physical = readFileSync('prisma/release/ao/application.prisma');
assert.equal(sha(physical), JSON.parse(readFileSync('prisma/release/ao/tier-s.lock.json')).application);
for (const [schema, content] of [
  ['application', physical],
  ['read', text],
]) {
  const file = dir + '/' + schema + '.prisma';
  writeFileSync(file, content);
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'generate', '--schema', file], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      CHECKPOINT_DISABLE: '1',
      DATABASE_URL: 'postgresql://localhost:1/not_used',
    },
    stdio: 'inherit',
  });
}
