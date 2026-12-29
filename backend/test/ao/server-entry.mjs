import { createRequire } from 'node:module';
import { readFileSync, realpathSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
assert.ok(process.send && process.connected);
function generated(folder, name, file, digest) {
  assert.equal(dirname(folder), process.cwd());
  assert.match(basename(folder), /^\.ao-app-[a-zA-Z0-9]{6}$/);
  assert.equal(realpathSync(folder), folder);
  const path = join(folder, name);
  assert.equal(realpathSync(path), path);
  const code = readFileSync(join(folder, file));
  assert.equal(createHash('sha256').update(code).digest('hex'), digest);
  // Prisma reformats the logical input in the generated output directory.
  const compiled =
    name === 'read-client' ? 'b3613621664efe839e37094c3813f1119b20ccba90b8793fc7f819962368d46d' : digest;
  assert.equal(
    createHash('sha256')
      .update(readFileSync(join(path, 'schema.prisma')))
      .digest('hex'),
    compiled,
  );
  return require(path).PrismaClient;
}
const { withRehearsal } = require('../../dist/src/ao/entry-context.js');
const { readOperations } = require('../../dist/src/ao/resolve.js');
const source = readFileSync('prisma/release/ao/r2-operations.json', 'utf8');
assert.throws(() => readOperations(source.replace('"preserve"', '"ignore"')), /MAP_CHANGED/);
const app = await withRehearsal(
  {
    NativeClient: generated(
      process.argv[2],
      'generated-ao-client',
      'application.prisma',
      require('../../prisma/release/ao/tier-s.lock.json').application,
    ),
    ReadClient: generated(
      process.argv[3],
      'read-client',
      'read.prisma',
      '5a614e1c1fb7ccf817c16ea05f8753069f6e3d04e5899cf562dd0bd6ab59573d',
    ),
  },
  () => require('../../dist/src/main.js').ready,
);
process.once('disconnect', async () => {
  await app.close();
  process.exit(0);
});
process.send({ origin: app.origin, diagnostics: app.diagnostics, controllers: app.controllers });
