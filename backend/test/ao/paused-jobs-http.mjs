// FX5, option A: AO-1 keeps the legacy schedulers suspended, and says so.
// - The list the screens show (src/app/components/ao/paused-jobs.ts, transpiled
//   here, not copied) is the server's list, and every entry is translated.
// - GET /backup/schedule reports no schedule and names the paused jobs, with
//   the same platform access as before.
// - No cron job or interval is registered in the running application.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const root = (p) => fileURLToPath(new URL('../../../' + p, import.meta.url));

async function screenList() {
  const ts = require('typescript');
  const js = ts.transpileModule(readFileSync(root('src/app/components/ao/paused-jobs.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return (await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))).pausedJobs;
}

export async function pausedJobsCheck(c, http, live) {
  const cases = [];
  const run = async (name, work) => {
    try {
      await work();
      cases.push({ name, ok: true });
    } catch (e) {
      cases.push({ name, ok: false, error: String(e?.message ?? e).split('\n')[0].slice(0, 300) });
    }
  };
  const server = require('../../dist/src/ao/paused-jobs').pausedJobs;
  await run('P1 screen list = server list', async () => {
    assert.deepEqual([...(await screenList())], [...server]);
  });
  await run('P2 every paused job is translated in every shipped language', async () => {
    for (const lang of ['en', 'ar', 'de', 'ru', 'sk', 'tr']) {
      const t = JSON.parse(readFileSync(root(`src/i18n/locales/${lang}/ui.json`), 'utf8')).pausedJobs;
      for (const k of server) assert.ok(t?.job?.[k]?.trim(), lang + ' ' + k);
      for (const k of ['manualBackup', 'savedOnly']) assert.ok(t?.hint?.[k]?.trim(), lang + ' hint ' + k);
      assert.ok(t?.title?.trim(), lang + ' title');
    }
  });
  await run('P3 schedule status keeps platform access (HR Manager 403)', async () => {
    await http('alice', 'GET', '/backup/schedule', 403);
  });
  await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('paused-admin','admin','SUPER')`);
  try {
    await run('P4 GET /backup/schedule reports the schedule as paused', async () => {
      const s = await http('admin', 'GET', '/backup/schedule', 200);
      assert.equal(s.active, false);
      assert.equal(s.nextRun, null);
      assert.equal(s.pausedInRelease, true);
      assert.deepEqual(s.pausedJobs, ['scheduledBackups', 'backupStaleAlert']);
      for (const k of s.pausedJobs) assert.ok(server.includes(k), k);
    });
  } finally {
    await c.query(`DELETE FROM platform_admins WHERE id='paused-admin'`);
  }
  await run('P5 no cron job or interval is registered', async () => {
    const { SchedulerRegistry } = require('@nestjs/schedule');
    const registry = live.app.get(SchedulerRegistry);
    assert.equal(registry.getCronJobs().size, 0, [...registry.getCronJobs().keys()].join(','));
    assert.deepEqual(registry.getIntervals(), []);
  });
  console.log('PAUSED-JOBS ' + JSON.stringify(cases));
  const failed = cases.filter((x) => !x.ok);
  if (failed.length) throw new Error('PAUSED-JOBS-FAILED ' + failed.map((f) => f.name + ': ' + f.error).join(' | '));
  return { pausedJobs: cases.length };
}
