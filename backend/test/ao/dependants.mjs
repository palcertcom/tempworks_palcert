import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { references } = require('../../dist/src/ao/references');
const { applyDependentAction } = require('../../dist/src/ao/dependants');

// One column per fixture, with the exact PostgreSQL type from the installed
// synthetic schema. Never update the source table. The only writable namespace
// during the action is pg_temp. Do not count these as HTTP endpoint tests.
export async function edgeActions(raw) {
  const report = [];
  const conflict = (e) => e.getStatus?.() === 409;
  for (const r of references().filter((r) => r.rule !== 'RETAIN')) {
    const end = new Error('intentional rollback');
    assert.match(r.child, /^[a-z_]+$/);
    assert.match(r.col, /^[a-zA-Z0-9_]+$/);
    await assert.rejects(
      raw.$transaction(async (tx) => {
        const table = '"' + r.child + '"',
          column = '"' + r.col + '"';
        await tx.$executeRawUnsafe(
          'CREATE TEMP TABLE ' +
            table +
            ' ON COMMIT DROP AS SELECT ' +
            column +
            ' FROM public.' +
            table +
            ' WITH NO DATA',
        );
        await tx.$executeRawUnsafe('SET LOCAL search_path TO pg_temp');
        const [guard] =
          await tx.$queryRaw`SELECT relnamespace=pg_my_temp_schema() AND relpersistence='t' AS ok FROM pg_class WHERE oid=to_regclass(${r.child})`;
        assert.equal(guard.ok, true);
        const target = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
        const other = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
        await tx.$executeRawUnsafe(
          'INSERT INTO pg_temp.' + table + ' (' + column + ') VALUES ($1),($1),($2),(NULL)',
          target,
          other,
        );
        const read = async () =>
          (
            await tx.$queryRawUnsafe(
              'SELECT ' + column + '::text AS value FROM pg_temp.' + table + ' ORDER BY 1 NULLS LAST',
            )
          ).map((x) => x.value);
        const apply = (id, count) => applyDependentAction(tx, r.key, r.parents[0], id, count);
        const initial = [target, target, other, null];
        assert.deepEqual(await read(), initial);
        await assert.rejects(applyDependentAction(tx, r.key, 'unregistered', target, 2), conflict);
        if (r.rule === 'RESTRICT') {
          await assert.rejects(apply(target, 0), conflict);
          await apply('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 0);
          assert.deepEqual(await read(), initial);
        } else {
          await tx.$executeRawUnsafe('SAVEPOINT mismatch');
          await assert.rejects(apply(target, 1), conflict);
          await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT mismatch');
          assert.deepEqual(await read(), initial);
          await apply(target, 2);
          assert.deepEqual(await read(), r.rule === 'CASCADE' ? [other, null] : [other, null, null, null]);
        }
        throw end;
      }),
      (e) => e === end,
    );
    report.push({ relationship: r.key, action: r.rule });
  }
  assert.equal(report.length, 40);
  return { scope: 'rollback-only temporary column projections', passed: report };
}
