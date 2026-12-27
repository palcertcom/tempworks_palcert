// REV-07 (independent review of cb0e39a), cron part of document 111.
// Reads the schedule metadata from the compiled application classes and asks
// the cron library that @nestjs/schedule 6 loads for the next run times from a
// fixed instant just before the 2026 European daylight-saving change. Jobs are
// never started. The expected instants are written out by hand (UTC), so a
// change of expression, time zone or library semantics fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DIST_DIR, backendRequire as req } from '../lib/paths.mjs';

const fromSchedule = createRequire(req.resolve('@nestjs/schedule'));
const { CronJob, validateCronExpression } = fromSchedule('cron');
const { SCHEDULE_CRON_OPTIONS } = fromSchedule('./dist/schedule.constants');
req('reflect-metadata');

// 2026-03-28 22:00 UTC = 23:00 in Bratislava (CET); CEST starts 2026-03-29 01:00 UTC.
const REF = new Date('2026-03-28T22:00:00Z');
function nextTwo(cronTime, timeZone) {
  const job = CronJob.from({ cronTime, timeZone, onTick: () => assert.fail('a job ran'), start: false });
  assert.equal(job.isActive, false);
  const first = job.cronTime.getNextDateFrom(REF, timeZone);
  const second = job.cronTime.getNextDateFrom(first.toJSDate(), timeZone);
  return [first, second].map(d => d.toUTC().toISO());
}

const DECORATED = [
  ['compliance/compliance.cron.js', 'ComplianceCron', 'tick', 'compliance-alert-generation', '0 */6 * * *', undefined, ['2026-03-29T00:00:00.000Z', '2026-03-29T06:00:00.000Z']],
  ['common/storage/storage-purge.service.js', 'StoragePurgeService', 'scheduled', 'tempworks-storage-purge', '*/10 * * * *', undefined, ['2026-03-28T22:10:00.000Z', '2026-03-28T22:20:00.000Z']],
  ['notifications/birthday-notification.cron.js', 'BirthdayNotificationCron', 'tick', 'employee-birthday-reminders', '0 9 * * *', 'Europe/Bratislava', ['2026-03-29T07:00:00.000Z', '2026-03-30T07:00:00.000Z']],
  ['contracts/contract-status.cron.js', 'ContractStatusCron', 'tick', 'contract-status-sweep', '20 0 * * *', 'Europe/Bratislava', ['2026-03-28T23:20:00.000Z', '2026-03-29T22:20:00.000Z']],
  ['backup/backup-schedule.service.js', 'BackupScheduleService', 'scheduledStaleness', 'tempworks-backup-staleness', '7 * * * *', undefined, ['2026-03-28T22:07:00.000Z', '2026-03-28T23:07:00.000Z']],
];

test('REV-07: the compiled @Cron schedules keep their expressions, zones and next run times', () => {
  assert.equal(process.env.TZ, 'UTC', 'the suite runs the server and the tests in UTC');
  assert.equal(fromSchedule('cron/package.json').version, '4.4.0');
  for (const [file, cls, method, name, cronTime, timeZone, expected] of DECORATED) {
    const Class = req(join(DIST_DIR, 'src', file))[cls];
    const meta = Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, Class.prototype[method]);
    assert.deepEqual({ ...meta }, { name, cronTime, ...(timeZone ? { timeZone } : {}) }, `${cls}.${method}`);
    assert.equal(validateCronExpression(cronTime).valid, true);
    assert.deepEqual(nextTwo(cronTime, timeZone), expected, `${cls}.${method}`);
  }
});

test('REV-07: runtime-built schedules (digest, backups) use the same library semantics across the DST change', () => {
  // DocumentDigestCron builds "<minute> <hour> * * *" with the configured zone;
  // BackupScheduleService passes BACKUP_SCHEDULE_CRON / _TZ through unchanged.
  assert.deepEqual(nextTwo('30 7 * * *', 'Europe/Bratislava'), ['2026-03-29T05:30:00.000Z', '2026-03-30T05:30:00.000Z']);
  assert.deepEqual(nextTwo('30 7 * * *', 'UTC'), ['2026-03-29T07:30:00.000Z', '2026-03-30T07:30:00.000Z']);
  // A local time that does not exist on the change day runs at the first valid instant (03:00 CEST).
  assert.deepEqual(nextTwo('15 2 * * *', 'Europe/Bratislava'), ['2026-03-29T01:00:00.000Z', '2026-03-30T00:15:00.000Z']);
  for (const bad of ['61 * * * *', '* * * *', '0 25 * * *']) assert.equal(validateCronExpression(bad).valid, false, bad);
  assert.throws(() => CronJob.from({ cronTime: '0 9 * * *', timeZone: 'Not/AZone', onTick() {}, start: false }));
});
