import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function payroll(c, http, employeeId, mode) {
  const make = (month) => ({
    employeeId,
    date: '2028-0' + month + '-12',
    status: 'PRESENT',
    checkIn: '08:00',
    checkOut: '16:00',
  });
  const rows = async (month) =>
    (
      await c.query('SELECT * FROM attendance_records WHERE "employeeId"=$1 AND date=$2', [
        employeeId,
        make(month).date,
      ])
    ).rows;
  const attach = async (id) => {
    const key = randomUUID();
    await c.query(
      `INSERT INTO documents(id,name,"documentTypeId","entityType","entityId","fileUrl","mimeType","fileSize","uploadedById","updatedAt","tenantId")
   VALUES ($1,'proof','term','ATTENDANCE',$2,'test','text/plain',1,'alice',now(),'A')`,
      [key, id],
    );
    return '/attendance/' + id + '/attachments/' + key;
  };
  for (const m of [2, 3]) {
    if (!(await rows(m)).length)
      await c.query(
        `INSERT INTO attendance_records(id,"employeeId",date,"updatedAt","tenantId")VALUES ($1,$2,$3,now(),'A')`,
        [randomUUID(), employeeId, make(m).date],
      );
    const before = await rows(m),
      id = before[0].id,
      path = '/attendance/' + id;
    const attachment = await attach(id);
    await http('alice', 'PATCH', path, 400, { notes: 'denied' });
    await http('alice', 'DELETE', path, 400);
    await http('alice', 'POST', path + '/clear', 400, {});
    await http('alice', 'DELETE', attachment, 400);
    await http('alice', 'DELETE', '/attendance/employees/' + employeeId + '/month/2028/' + m, 400);
    assert.deepEqual(await rows(m), before);
  }
  const bulk = await http('alice', 'POST', '/attendance/bulk', 201, { records: [make(2), make(3), make(5)] });
  assert.equal(bulk.processed, 1);
  assert.equal(bulk.errors.length, 2);
  const apply = await http('alice', 'POST', '/attendance/bulk-apply', 201, {
    employeeId,
    status: 'PRESENT',
    dates: [2, 3, 6].map((m) => make(m).date),
    checkIn: '08:00',
    checkOut: '16:00',
  });
  assert.deepEqual(
    apply.results.map((x) => x.outcome),
    ['skipped_locked', 'skipped_locked', 'created'],
  );
  const id = (await rows(5))[0].id;
  const path = '/attendance/' + id;
  await http('reader', 'DELETE', path, 403);
  await http('other', 'DELETE', path, 404);
  await http('alice', 'PATCH', path, 200, { notes: 'updated' });
  assert.equal((await rows(5))[0].notes, 'updated');
  await http('alice', 'DELETE', await attach(id), 200);
  await http('alice', 'POST', path + '/clear', 200, {});
  assert.equal((await rows(5)).length, 0);
  await http('alice', 'DELETE', '/attendance/employees/' + employeeId + '/month/2028/6', 200);
  assert.equal((await rows(6)).length, 0);
  const row = await http('alice', 'POST', '/attendance', 201, make(7));
  await http('alice', 'DELETE', '/attendance/' + row.id, 200);
  assert.equal((await rows(7)).length, 0);
  return { mode, writeRoutes: 8, lockedMonths: [2, 3], bulkRejected: 4 };
}

// A real competing session wins the monthly key first. Poll PostgreSQL's
// blocking graph to prove that the request reached the barrier, then commit.
// Both lock creation and release are fixture operations on legacy rows only.
export async function race(c, http, employeeId, month) {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { tenantMonthLockKey } = require('../../dist/src/attendance/payroll-lock.enforcement');
  const { employeeMonthLockKey } = require('../../dist/src/attendance/attendance-lock.policy');
  const data = {
    employeeId,
    date: '2028-0' + month + '-18',
    status: 'PRESENT',
    checkIn: '08:00',
    checkOut: '16:00',
  };
  const id = randomUUID();
  const keys = [tenantMonthLockKey('A', 2028, month), employeeMonthLockKey(employeeId, 2028, month)];
  const outcomes = [];
  for (const key of keys) {
    for (const lock of [true, false]) {
      await c.query('BEGIN');
      let pending;
      try {
        await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key]);
        if (lock)
          await c.query(
            'INSERT INTO attendance_locked_periods(id,"tenantId","employeeId",year,month) VALUES($1,$2,$3,2028,$4)',
            [id, 'A', key === keys[0] ? null : employeeId, month],
          );
        else await c.query('DELETE FROM attendance_locked_periods WHERE id=$1', [id]);
        pending = http('alice', 'POST', '/attendance', lock ? 400 : 201, data);
        pending.catch(() => {});
        const deadline = Date.now() + 12000;
        let waited = false;
        do {
          const { rows } =
            await c.query(`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database()
      AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked`);
          if (rows[0].blocked) {
            waited = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        } while (Date.now() < deadline);
        assert.ok(waited, 'expected a payroll lock conflict');
        await c.query('COMMIT');
        const result = await pending;
        if (!lock) await http('alice', 'DELETE', '/attendance/' + result.id, 200);
        assert.equal(
          (
            await c.query('SELECT 1 FROM attendance_records WHERE "employeeId"=$1 AND date=$2', [
              employeeId,
              data.date,
            ])
          ).rowCount,
          0,
        );
        outcomes.push((key === keys[0] ? 'tenant' : 'employee') + (lock ? '-closed' : '-released'));
      } catch (e) {
        await c.query('ROLLBACK');
        await pending?.catch(() => {});
        throw e;
      }
    }
  }
  return outcomes;
}
