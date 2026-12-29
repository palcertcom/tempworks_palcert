// Phase 6 Package A — notification reliability (REV-066 .. REV-071, R-3, R-4).
//
//   REV-066  per-event digest preferences (each row filtered on its own event)
//   REV-067  scheduled digest = due, previously unsent reminders (EMAIL ledger)
//   REV-068  durable runs: weekend deferral, overlapping instances, leases,
//   R-4      resumable progress, stale workers, provider outcomes
//   REV-069  bounded processing and segmentation (> 5,200 documents)
//   REV-070  one ownership / eligibility rule at scan, claim and delivery
//   REV-071  platform authority re-read inside sensitive transactions
//   R-3      contract and workflow deadline reminders on a durable ledger
//
// In-process against the compiled services and the fixture database, with an
// INJECTED clock and CAPTURED e-mail (the transport is an in-memory recorder;
// the run refuses to start when a delivery key is configured). Instants are in
// 2027–2028, after the fixture server's clock, so the server's own background
// workers never claim a test run or message. Authorization over HTTP. All data
// is synthetic (labels P6N_*).
import { after, before } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb, txClient } from '../lib/db.mjs';
import { p2id, employee, applicant, document, cloneRow, codeOf } from '../lib/phase2.mjs';
import { workflowWith } from '../lib/phase4.mjs';
import { backendRequire, BACKEND_DIR, dbUrl, readEnvFile, DIST_DIR } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

const at = (iso) => new Date(iso);
const DAY = 86_400_000;
const day = (ymd) => new Date(`${ymd}T00:00:00Z`);
const plusDays = (d, n) => new Date(d.getTime() + n * DAY);
const ymd = (d) => d.toISOString().slice(0, 10);

let prisma, pool, Notifications, Worker, Cron, Email, policy, cronMod;
const P = {};
let seeded;

const ALL = ['DOCUMENT_EXPIRING_SOON', 'DOCUMENT_EXPIRED', 'DOCUMENT_REJECTED'];
const prefs = (on) => JSON.stringify(Object.fromEntries(ALL.map((e) => [e, { in_app: true, email: on.includes(e) }])));

async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const dist = (p) => import(pathToFileURL(join(DIST_DIR, 'src', p)).href);
    ({ NotificationsService: Notifications } = await dist('notifications/notifications.service.js'));
    ({ NotificationEmailWorker: Worker } = await dist('notifications/notification-email-worker.service.js'));
    cronMod = await dist('notifications/document-digest.cron.js');
    Cron = cronMod.DocumentDigestCron;
    ({ EmailService: Email } = await dist('email/email.service.js'));
    policy = await dist('notifications/delivery-policy.js');
    await one('SELECT 1');
    const { Pool } = backendRequire('pg');
    const { PrismaPg } = backendRequire('@prisma/adapter-pg');
    const { PrismaClient } = backendRequire('@prisma/client');
    pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 6 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

    P.E_A = await employee('P6N_EA', { tenant: 'A', agency: 'AG_A1', firstName: 'Reliable', lastName: 'Alpha' });
    P.E_B = await employee('P6N_EB', { tenant: 'B', agency: 'AG_B1', firstName: 'Reliable', lastName: 'Beta' });
    P.T_INH = (await one(
      `INSERT INTO document_types (id, name, category, "expiryReminderDays", "updatedAt") VALUES ($1, 'P6N TYPE INH', 'Synthetic', '{}'::int[], now())
       ON CONFLICT (id) DO UPDATE SET "deletedAt" = NULL RETURNING id`, [p2id('P6N_T_INH')])).id;
    P.T_10_9 = (await one(
      `INSERT INTO document_types (id, name, category, "expiryReminderDays", "updatedAt") VALUES ($1, 'P6N TYPE 10-9', 'Synthetic', '{10,9}'::int[], now())
       ON CONFLICT (id) DO UPDATE SET "expiryReminderDays" = EXCLUDED."expiryReminderDays", "deletedAt" = NULL RETURNING id`, [p2id('P6N_T_10_9')])).id;
    return P;
  })();
  return seeded;
}
before(seed);
after(async () => { await prisma?.$disconnect().catch(() => {}); await pool?.end().catch(() => {}); await closeDb(); });

/** A synthetic HR Manager of tenant A (home agency A1) with its own preference matrix. */
async function recipient(label, { on = ALL, membership = 'ACTIVE' } = {}) {
  const id = await cloneRow('users', ids.U_A_HR, { id: p2id(label), email: `${label.toLowerCase().replace(/_/g, '.')}@phase6.test`, lastName: label });
  await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "updatedAt") VALUES ($1, $2, $3, $4::"MembershipStatus", now(), now()) ON CONFLICT DO NOTHING`,
    [p2id(`${label}_TM`), id, ids.T_A, membership]);
  await q(`INSERT INTO notification_preferences (id, "userId", "updatedAt", preferences) VALUES ($1, $2, now(), $3::jsonb)
           ON CONFLICT ("userId") DO UPDATE SET preferences = EXCLUDED.preferences`, [p2id(`${label}_PREF`), id, prefs(on)]);
  return id;
}
const emailOf = (label) => `${label.toLowerCase().replace(/_/g, '.')}@phase6.test`;

// ── In-process harness ──────────────────────────────────────────────────────
function services(now, { accept = true, patch } = {}) {
  const config = { get: (k, dflt) => (k === 'FRONTEND_URL' ? 'https://app.phase6.example.test' : k === 'RESEND_API_KEY' ? '' : dflt) };
  const email = new Email(config);
  need(!email.apiKey, 'an e-mail delivery key is configured — refusing to run');
  const sent = [];
  email.sendMail = async (to, subject, html) => {
    const ok = typeof accept === 'function' ? accept(to, html) : accept;
    sent.push({ to, subject, html, accepted: ok === true });
    if (ok === 'throw') throw new Error('synthetic crash after the provider accepted the message');
    return ok;
  };
  const notifications = new Notifications(prisma, undefined);
  notifications.clock = policy.fixedClock(now);
  patch?.(notifications);
  const cron = new Cron(prisma, email, notifications, { deleteCronJob() {}, addCronJob() {} });
  cron.clock = policy.fixedClock(now);
  const worker = new Worker(prisma, email, { get: (cls) => (cls === Cron ? cron : notifications) });
  worker.clock = policy.fixedClock(now);
  return { notifications, worker, cron, email, sent };
}
/** Step the outbox worker until a pass does nothing (other tests' rows are delivered to the recorder too). */
async function drain(s, now) {
  for (let i = 0; i < 400; i += 1) {
    const r = await s.worker.runOnce({ now });
    if (!(r.sent + r.failed + r.cancelled + r.deferred)) break;
  }
}
const doc = (label, { tenant = 'A', owner, type, expiry, status = 'VERIFIED', extra = {} }) =>
  document(label, { tenant, ownerId: owner ?? (tenant === 'B' ? P.E_B : P.E_A), typeId: type ?? P.T_INH, status, expiryDate: expiry, extra });
const has = (html, label) => new RegExp(`P2DOC ${label}(?![A-Za-z0-9_])`).test(html);
const mailsTo = (s, label) => s.sent.filter((m) => m.to === emailOf(label));
const mailsWith = (s, label, docLabel) => mailsTo(s, label).filter((m) => has(m.html, docLabel));
const items = (docId, userId) => q(`SELECT i.*, o.status AS "outboxStatus" FROM notification_digest_items i LEFT JOIN notification_email_outbox o ON o.id::text = i."outboxId"
  WHERE i."documentId" = $1 ${userId ? 'AND i."recipientUserId" = $2' : ''} ORDER BY i."intervalDays" DESC, i."createdAt"`, userId ? [docId, userId] : [docId]);
const runOf = (slot) => one(`SELECT * FROM notification_digest_runs WHERE "slotKey" = $1`, [`SCHEDULED:${slot}`]);
/** One scheduled day: record + execute the run (flush to the outbox), optionally deliver. */
async function scheduledDay(now, { deliver = true, opts } = {}) {
  const s = services(now, opts);
  const r = await s.cron.scheduledRun(now);
  if (deliver) await drain(s, now);
  return { s, r };
}

// ── REV-066 ─────────────────────────────────────────────────────────────────
const T_PREF = at('2027-02-02T08:00:00Z'); // Tue 09:00 CET
secTest('P6-DIGEST-PREF-EVENT-01', { area: 'notifications', sec: ['REV-066', 'P6-DIGEST-POLICY'], title: 'every digest row is filtered on its own event preference: expiring-only, expired-only, rejected-only, mixed, none; Send Me applies the same rule' }, async () => {
  await seed();
  const U = {
    SOON: await recipient('P6N_R_SOON', { on: ['DOCUMENT_EXPIRING_SOON'] }),
    EXP: await recipient('P6N_R_EXP', { on: ['DOCUMENT_EXPIRED'] }),
    REJ: await recipient('P6N_R_REJ', { on: ['DOCUMENT_REJECTED'] }),
    MIX: await recipient('P6N_R_MIX', { on: ['DOCUMENT_EXPIRING_SOON', 'DOCUMENT_REJECTED'] }),
    NONE: await recipient('P6N_R_NONE', { on: [] }),
  };
  const D = {
    SOON: await doc('P6N_PREF_SOON', { expiry: plusDays(day('2027-02-02'), 5) }),
    EXP: await doc('P6N_PREF_EXP', { expiry: day('2027-01-20') }),
    REJ: await doc('P6N_PREF_REJ', { status: 'REJECTED', expiry: day('2028-06-01') }),
  };
  const { s } = await scheduledDay(T_PREF);
  const got = (u) => ['SOON', 'EXP', 'REJ'].filter((k) => mailsTo(s, `P6N_R_${u}`).some((m) => has(m.html, `P6N_PREF_${k}`)));
  violation('EXPIRING_ONLY', JSON.stringify(got('SOON')) === '["SOON"]', JSON.stringify(got('SOON')));
  violation('EXPIRED_ONLY', JSON.stringify(got('EXP')) === '["EXP"]', JSON.stringify(got('EXP')));
  violation('REJECTED_ONLY', JSON.stringify(got('REJ')) === '["REJ"]', JSON.stringify(got('REJ')));
  violation('MIXED', JSON.stringify(got('MIX')) === '["SOON","REJ"]', JSON.stringify(got('MIX')));
  violation('NONE', mailsTo(s, 'P6N_R_NONE').length === 0, `${mailsTo(s, 'P6N_R_NONE').length} mail(s) to an all-off recipient`);
  // State: only the wanted reminders exist, and they are SENT.
  const st = async (d, u) => (await items(d, u)).map((i) => `${i.eventType}:${i.status}`).join(',');
  violation('ITEMS_SENT', await st(D.SOON, U.SOON) === 'DOCUMENT_EXPIRING_SOON:SENT' && await st(D.EXP, U.SOON) === '' && await st(D.REJ, U.REJ) === 'DOCUMENT_REJECTED:SENT', `${await st(D.SOON, U.SOON)} / ${await st(D.EXP, U.SOON)} / ${await st(D.REJ, U.REJ)}`);
  violation('NOTHING_FOR_NONE', (await q(`SELECT 1 FROM notification_digest_items WHERE "recipientUserId" = $1`, [U.NONE])).length === 0, 'reminders recorded for an all-off recipient');
  // Manual Send Me (live snapshot): the same per-row rule.
  const m = services(T_PREF);
  await m.cron.runOnce({ onlyUserId: U.SOON, now: T_PREF });
  const rows = (k) => mailsTo(m, 'P6N_R_SOON').some((x) => has(x.html, `P6N_PREF_${k}`));
  violation('SEND_ME_PER_EVENT', rows('SOON') && !rows('EXP') && !rows('REJ'), `Send Me rows: ${['SOON', 'EXP', 'REJ'].filter(rows)}`);
});

secTest('P6-DIGEST-PREF-UNKNOWN-01', { area: 'notifications', sec: ['REV-066'], title: 'an unreadable preference is not permission and does not consume the reminder: skipped while unreadable, delivered once readable; an explicit opt-out is never delivered' }, async () => {
  await seed();
  const u = await recipient('P6N_R_TMP', { on: ALL });
  const d = await doc('P6N_TMP_SOON', { expiry: plusDays(day('2027-02-03'), 4) });
  const failing = (n) => { const real = n.channelDecision.bind(n); n.channelDecision = async (uid, ev, ch) => (uid === u ? 'UNKNOWN' : real(uid, ev, ch)); };
  const first = await scheduledDay(at('2027-02-03T08:00:00Z'), { opts: { patch: failing } });
  violation('NOT_SENT_WHILE_UNREADABLE', mailsWith(first.s, 'P6N_R_TMP', 'P6N_TMP_SOON').length === 0, 'delivered on an unreadable preference');
  violation('NOT_CONSUMED', (await items(d, u)).length === 0 && (await q(`SELECT 1 FROM notification_dedup_ledger WHERE "documentId" = $1 AND "recipientUserId" = $2 AND channel = 'EMAIL'`, [d, u])).length === 0, 'the reminder was consumed by a lookup failure');
  const rep = await first.s.cron.runReport((await runOf('2027-02-03')).id);
  violation('COUNTED_UNKNOWN', rep.counters.unknownPreference >= 1, JSON.stringify(rep.counters));
  const second = await scheduledDay(at('2027-02-04T08:00:00Z'));
  violation('DELIVERED_WHEN_READABLE', mailsWith(second.s, 'P6N_R_TMP', 'P6N_TMP_SOON').length === 1 && (await items(d, u)).map((i) => i.status).join() === 'SENT', JSON.stringify(await items(d, u)));
});

secTest('P6-DIGEST-PREF-QUEUED-01', { area: 'notifications', sec: ['REV-066', 'REV-070'], title: 'a preference turned off while the reminder is queued cancels it at delivery (PREFERENCE_OFF); an unreadable preference at delivery retries without losing it' }, async () => {
  await seed();
  const uOff = await recipient('P6N_R_QOFF', { on: ALL });
  const uTmp = await recipient('P6N_R_QTMP', { on: ALL });
  const d = await doc('P6N_Q_EXP', { expiry: day('2027-01-25') });
  const T = at('2027-02-05T08:00:00Z');
  await scheduledDay(T, { deliver: false });
  violation('QUEUED', (await items(d, uOff))[0]?.status === 'QUEUED' && (await items(d, uTmp))[0]?.status === 'QUEUED', 'not queued');
  await q(`UPDATE notification_preferences SET preferences = $2::jsonb WHERE "userId" = $1`, [uOff, prefs(['DOCUMENT_EXPIRING_SOON'])]);
  const s1 = services(T, { patch: (n) => { const real = n.channelDecision.bind(n); n.channelDecision = async (uid, ev, ch) => (uid === uTmp ? 'UNKNOWN' : real(uid, ev, ch)); } });
  await drain(s1, T);
  const off = (await items(d, uOff))[0];
  violation('CANCELLED_PREFERENCE_OFF', off.status === 'CANCELLED' && off.cancelReason === 'PREFERENCE_OFF' && !mailsWith(s1, 'P6N_R_QOFF', 'P6N_Q_EXP').length, JSON.stringify(off));
  const tmp = (await items(d, uTmp))[0];
  violation('RETRY_KEPT', tmp.status === 'QUEUED' && !mailsTo(s1, 'P6N_R_QTMP').length, JSON.stringify(tmp));
  const T2 = new Date(T.getTime() + 20 * 60_000); // after the digest retry back-off
  const s2 = services(T2);
  await drain(s2, T2);
  violation('DELIVERED_ON_RETRY', (await items(d, uTmp))[0].status === 'SENT' && mailsWith(s2, 'P6N_R_QTMP', 'P6N_Q_EXP').length === 1, JSON.stringify(await items(d, uTmp)));
});

// ── REV-067 ─────────────────────────────────────────────────────────────────
secTest('P6-DIGEST-NO-REPEAT-01', { area: 'notifications', sec: ['REV-067', 'P6-DIGEST-POLICY'], title: 'the scheduled digest sends each due reminder once: an expired document is not re-sent the next day; an expiring document comes again only at its next interval; Send Me does not consume reminders' }, async () => {
  await seed();
  const u = await recipient('P6N_R_REPEAT', { on: ALL });
  const dExp = await doc('P6N_REP_EXP', { expiry: day('2027-02-01') });
  const dSoon = await doc('P6N_REP_SOON', { expiry: day('2027-02-24') }); // Tue 09 → 15 days left: interval 30; Wed 10 → 14: interval 14
  const ledger = async () => (await one(`SELECT count(*)::int n FROM notification_dedup_ledger WHERE "recipientUserId" = $1 AND channel = 'EMAIL'`, [u])).n;
  const d1 = await scheduledDay(at('2027-02-09T08:00:00Z'));
  violation('DAY1_BOTH', mailsWith(d1.s, 'P6N_R_REPEAT', 'P6N_REP_EXP').length === 1 && mailsWith(d1.s, 'P6N_R_REPEAT', 'P6N_REP_SOON').length === 1, 'day 1 incomplete');
  const before = await ledger();
  const m = services(at('2027-02-09T09:00:00Z'));
  await m.cron.runOnce({ onlyUserId: u, now: at('2027-02-09T09:00:00Z') });
  violation('SEND_ME_SHOWS', mailsWith(m, 'P6N_R_REPEAT', 'P6N_REP_EXP').length === 1, 'Send Me did not show the live state');
  violation('SEND_ME_NOT_CONSUMING', (await ledger()) === before, 'Send Me consumed scheduled reminders');
  const d2 = await scheduledDay(at('2027-02-10T08:00:00Z'));
  violation('EXPIRED_NOT_REPEATED', mailsWith(d2.s, 'P6N_R_REPEAT', 'P6N_REP_EXP').length === 0, 'the expired document was e-mailed again');
  violation('NEXT_INTERVAL', mailsWith(d2.s, 'P6N_R_REPEAT', 'P6N_REP_SOON').length === 1
    && (await items(dSoon, u)).map((i) => `${i.intervalDays}:${i.status}`).join() === '30:SENT,14:SENT', JSON.stringify((await items(dSoon, u)).map((i) => [i.intervalDays, i.status])));
  void dExp;
});

secTest('P6-DIGEST-WEEKEND-INTERVALS-01', { area: 'notifications', sec: ['REV-067', 'REV-068', 'BD-36'], title: 'intervals reached on Saturday and Sunday are both kept and arrive in ONE Monday 08:00 e-mail (one table row, the most urgent); nothing goes out on the weekend' }, async () => {
  await seed();
  const u = await recipient('P6N_R_WKND', { on: ALL });
  const d = await doc('P6N_WKND_10_9', { type: P.T_10_9, expiry: day('2027-02-23') }); // Sat 13: 10 days; Sun 14: 9 days
  const sat = await scheduledDay(at('2027-02-13T11:00:00Z'));
  const sun = await scheduledDay(at('2027-02-14T11:00:00Z'));
  violation('NOTHING_ON_WEEKEND', !mailsTo(sat.s, 'P6N_R_WKND').length && !mailsTo(sun.s, 'P6N_R_WKND').length, 'a weekend e-mail');
  const mon = await scheduledDay(at('2027-02-15T07:00:00Z'));
  const mine = mailsTo(mon.s, 'P6N_R_WKND').filter((m) => has(m.html, 'P6N_WKND_10_9'));
  const it = await items(d, u);
  violation('BOTH_INTERVALS_KEPT', it.map((i) => `${i.intervalDays}:${i.status}`).join() === '10:SENT,9:SENT' && it[0].outboxId === it[1].outboxId, JSON.stringify(it.map((i) => [i.intervalDays, i.status, i.outboxId])));
  violation('ONE_EMAIL_ONE_ROW', mine.length === 1 && mine[0].html.match(/P2DOC P6N_WKND_10_9(?![A-Za-z0-9_])/g).length === 1, `${mine.length} e-mail(s)`);
  const runs = await q(`SELECT "slotKey", status, "lastError" FROM notification_digest_runs WHERE "slotKey" IN ('SCHEDULED:2027-02-13','SCHEDULED:2027-02-14','SCHEDULED:2027-02-15') ORDER BY "slotKey"`);
  violation('RUNS_COMPLETED', runs.length === 3 && runs.every((r) => r.status === 'COMPLETED'), JSON.stringify(runs));
});

// ── REV-068 / R-4 ───────────────────────────────────────────────────────────
secTest('P6-DIGEST-MONDAY-EARLY-01', { area: 'notifications', sec: ['REV-068', 'BD-36'], title: 'a Monday run scheduled before 08:00 does not consume the weekend run: the Saturday run stays pending until 08:00 and is never retrospective' }, async () => {
  await seed();
  const u = await recipient('P6N_R_EARLY', { on: ALL });
  const d = await doc('P6N_EARLY_10_9', { type: P.T_10_9, expiry: day('2027-03-02') }); // Sat 20: 10 days; Mon 22: 8 → 9
  await scheduledDay(at('2027-02-20T11:00:00Z'));
  const early = await scheduledDay(at('2027-02-22T06:00:00Z')); // Mon 07:00 CET
  const sat = await runOf('2027-02-20');
  violation('WEEKEND_RUN_KEPT', sat.status === 'PENDING' && sat.eligibleAt.toISOString() === '2027-02-22T07:00:00.000Z', JSON.stringify({ status: sat.status, eligibleAt: sat.eligibleAt }));
  violation('MONDAY_SENT', mailsWith(early.s, 'P6N_R_EARLY', 'P6N_EARLY_10_9').length === 1, 'the Monday 07:00 run sent nothing');
  const s = services(at('2027-02-22T07:00:00Z'));
  const n = await s.cron.executeDueRuns(at('2027-02-22T07:00:00Z'));
  await drain(s, at('2027-02-22T07:00:00Z'));
  violation('SATURDAY_EXECUTED_AT_0800', n === 1 && (await runOf('2027-02-20')).status === 'COMPLETED', `executed ${n}`);
  violation('NO_RETROSPECTIVE', !mailsWith(s, 'P6N_R_EARLY', 'P6N_EARLY_10_9').length && (await items(d, u)).map((i) => i.intervalDays).join() === '9', JSON.stringify((await items(d, u)).map((i) => i.intervalDays)));
});

secTest('P6-DIGEST-INSTANCES-01', { area: 'notifications', sec: ['REV-068', 'R-4'], title: 'two application instances firing together create ONE run, execute it once and send one e-mail per recipient' }, async () => {
  await seed();
  await recipient('P6N_R_INST', { on: ALL });
  await doc('P6N_INST_EXP', { expiry: day('2027-02-15') });
  const T = at('2027-02-23T08:00:00Z');
  const a = services(T); const b = services(T);
  const [ra, rb] = await Promise.all([a.cron.scheduledRun(T), b.cron.scheduledRun(T)]);
  const runs = await q(`SELECT id, status FROM notification_digest_runs WHERE "slotKey" = 'SCHEDULED:2027-02-23'`);
  violation('ONE_RUN', runs.length === 1 && ra.runId === rb.runId && runs[0].status === 'COMPLETED' && ra.executed + rb.executed === 1, JSON.stringify({ runs, ra, rb }));
  await Promise.all([drain(a, T), drain(b, T)]);
  const total = [...mailsWith(a, 'P6N_R_INST', 'P6N_INST_EXP'), ...mailsWith(b, 'P6N_R_INST', 'P6N_INST_EXP')];
  violation('ONE_EMAIL', total.length === 1, `${total.length} e-mail(s)`);
});

secTest('P6-DIGEST-CRASH-RESUME-01', { area: 'notifications', sec: ['REV-068', 'R-4', 'REV-069'], title: 'a worker that dies mid-scan / mid-flush leaves a durable cursor: another instance cannot take the run before the lease expires, then resumes it; the stale worker can no longer write; no reminder is duplicated' }, async () => {
  await seed();
  const u = await recipient('P6N_R_CRASH', { on: ALL });
  const docs = [];
  for (let i = 0; i < 6; i += 1) docs.push(await doc(`P6N_CRASH_${i}`, { expiry: day('2027-02-10') }));
  const T = at('2027-02-24T08:00:00Z');
  const keep = { scan: Cron.SCAN_BATCH, flush: Cron.FLUSH_BATCH };
  Cron.SCAN_BATCH = 20; Cron.FLUSH_BATCH = 3;
  try {
    const a = services(T);
    await a.cron.ensureRun(T);
    const runA = await a.cron.claimNextRun(T);
    need(runA, 'no run claimed');
    violation('PAUSED', (await a.cron.processRun(runA, T, { maxSteps: 2 })) === 'PAUSED', 'the scan finished in two batches; the test would pass vacuously');
    const mid = await runOf('2027-02-24');
    violation('CURSOR_DURABLE', mid.status === 'RUNNING' && mid.phase === 'SCAN' && !!mid.scanCursor, JSON.stringify({ status: mid.status, phase: mid.phase, cursor: mid.scanCursor }));
    // "Crash": worker A stops. Another instance before the lease expires cannot take the run.
    const b = services(at('2027-02-24T08:05:00Z'));
    violation('LEASE_RESPECTED', (await b.cron.executeDueRuns(at('2027-02-24T08:05:00Z'))) === 0 && (await runOf('2027-02-24')).claimToken === runA.claimToken, 'the run was taken over before its lease expired');
    // After the lease: recovered and resumed by B from the persisted cursor.
    const T2 = at('2027-02-24T08:11:00Z');
    const c = services(T2);
    const runC = await (async () => { await c.cron.recoverExpiredRuns(T2); return c.cron.claimNextRun(T2); })();
    violation('RESUMED_AT_CURSOR', runC?.id === runA.id && runC.scanCursor === mid.scanCursor && runC.attemptCount === 2, JSON.stringify({ id: runC?.id, cursor: runC?.scanCursor, attempts: runC?.attemptCount }));
    // Into the FLUSH phase, then "crash" again after one flush batch.
    let state;
    for (let i = 0; i < 1000 && (state = (await runOf('2027-02-24'))).phase === 'SCAN'; i += 1) await c.cron.processRun(runC, T2, { maxSteps: 1 });
    await c.cron.processRun(runC, T2, { maxSteps: 1 });
    const fl = await runOf('2027-02-24');
    // The stale worker A tries to continue: refused, nothing written.
    const itemsBefore = (await one(`SELECT count(*)::int n FROM notification_digest_items WHERE "runId" = $1`, [runA.id])).n;
    let stale = null;
    try { await a.cron.processRun(runA, T, { maxSteps: 1 }); } catch (e) { stale = e; }
    violation('STALE_WORKER_REFUSED', stale instanceof cronMod.DigestClaimLost && (await one(`SELECT count(*)::int n FROM notification_digest_items WHERE "runId" = $1`, [runA.id])).n === itemsBefore, `stale worker: ${stale?.constructor?.name ?? 'no error'}`);
    const T3 = at('2027-02-24T08:30:00Z');
    const d = services(T3);
    await d.cron.executeDueRuns(T3);
    const done = await runOf('2027-02-24');
    violation('COMPLETED_AFTER_RECOVERY', done.status === 'COMPLETED' && done.attemptCount === 3 && (fl.phase === 'FLUSH' || fl.phase === 'DONE'), JSON.stringify({ status: done.status, attempts: done.attemptCount, flushPhase: fl.phase }));
    await drain(d, T3);
    const mine = await q(`SELECT "documentId", count(*)::int n, min(status) s FROM notification_digest_items WHERE "recipientUserId" = $1 AND "documentId" = ANY($2::text[]) GROUP BY "documentId"`, [u, docs]);
    violation('NO_DUPLICATE_REMINDER', mine.length === docs.length && mine.every((r) => r.n === 1 && r.s === 'SENT'), JSON.stringify(mine));
    const seen = docs.map((_, i) => mailsTo(d, 'P6N_R_CRASH').reduce((n, m) => n + (m.html.match(new RegExp(`P2DOC P6N_CRASH_${i}(?![A-Za-z0-9_])`, 'g')) ?? []).length, 0));
    violation('EACH_DELIVERED_ONCE', seen.every((n) => n === 1), JSON.stringify(seen));
  } finally { Cron.SCAN_BATCH = keep.scan; Cron.FLUSH_BATCH = keep.flush; }
});

secTest('P6-DIGEST-DELIVERY-OUTCOMES-01', { area: 'notifications', sec: ['R-4', 'REV-067'], title: 'delivery states: a crash before the transport is recovered and delivered once; a rejection retries and ends FAILED (items FAILED); a crash after acceptance is re-sent (documented at-least-once boundary); items are SENT only with acceptance' }, async () => {
  await seed();
  const uRej = await recipient('P6N_R_REJECTED', { on: ALL });
  const uCrash = await recipient('P6N_R_AFTERACC', { on: ALL });
  const uBefore = await recipient('P6N_R_BEFORE', { on: ALL });
  const d = await doc('P6N_OUTCOME_EXP', { expiry: day('2027-02-18') });
  const T = at('2027-02-25T08:00:00Z');
  await scheduledDay(T, { deliver: false });
  const rowOf = async (u) => one(`SELECT o.* FROM notification_email_outbox o JOIN notification_digest_items i ON i."outboxId" = o.id::text WHERE i."documentId" = $1 AND i."recipientUserId" = $2`, [d, u]);
  violation('CREATED_NOT_SENT', (await items(d, uRej))[0].status === 'QUEUED' && (await rowOf(uRej)).status === 'PENDING', 'an outbox row counted as delivered');
  // Crash BEFORE the transport: the row is claimed (SENDING), the worker dies.
  const before = await rowOf(uBefore);
  await q(`UPDATE notification_email_outbox SET status = 'SENDING', "claimToken" = 'p6n-dead', "claimedAt" = $2 WHERE id = $1`, [before.id, T]);
  const rej = (to) => (to === emailOf('P6N_R_REJECTED') ? false : to === emailOf('P6N_R_AFTERACC') ? 'throw' : true);
  const all = [];
  // Attempts 1..3 (the digest retry back-off is 15 minutes).
  for (const [i, when] of [[1, T], [2, at('2027-02-25T08:20:00Z')], [3, at('2027-02-25T08:40:00Z')]]) {
    const s = services(when, { accept: rej });
    await drain(s, when);
    all.push(...s.sent);
    if (i === 1) {
      violation('REJECTION_RETRIES', (await rowOf(uRej)).status === 'PENDING' && (await rowOf(uRej)).attemptCount === 1 && (await items(d, uRej))[0].status === 'QUEUED', JSON.stringify(await rowOf(uRej)));
      violation('NOT_TOUCHED_BEFORE_LEASE', (await rowOf(uBefore)).status === 'SENDING', 'a claimed row was touched before its lease expired');
    }
  }
  const r = await rowOf(uRej);
  violation('REJECTION_FAILED', r.status === 'FAILED' && r.attemptCount === 3 && (await items(d, uRej))[0].status === 'FAILED', JSON.stringify({ status: r.status, attempts: r.attemptCount, item: (await items(d, uRej))[0].status }));
  // Accepted by the provider, then the worker failed before recording it:
  // the message is handed over again (at least once) — never SENT without a record.
  const ac = await rowOf(uCrash);
  const handed = all.filter((m) => m.to === emailOf('P6N_R_AFTERACC') && has(m.html, 'P6N_OUTCOME_EXP')).length;
  violation('AT_LEAST_ONCE_BOUNDARY', ac.attemptCount === 3 && handed === 3 && ac.status === 'FAILED' && (await items(d, uCrash))[0].status === 'FAILED', JSON.stringify({ status: ac.status, attempts: ac.attemptCount, handed }));
  // The dead claim was recovered after the 10-minute lease and delivered exactly once.
  const once = all.filter((m) => m.to === emailOf('P6N_R_BEFORE') && has(m.html, 'P6N_OUTCOME_EXP')).length;
  violation('RECOVERED_DELIVERED_ONCE', (await rowOf(uBefore)).status === 'SENT' && (await items(d, uBefore))[0].status === 'SENT' && once === 1, JSON.stringify({ row: (await rowOf(uBefore)).status, once }));
});

secTest('P6-DIGEST-CALENDAR-01', { area: 'notifications', sec: ['REV-068', 'BD-36'], title: 'DST weekend and year boundary: a Saturday run is eligible on Monday 08:00 Europe/Bratislava (CEST after the change, the next year after New Year); a Friday run is not deferred' }, async () => {
  await seed();
  const cases = [
    ['2027-03-27T11:00:00Z', 'SCHEDULED:2027-03-27', '2027-03-29T06:00:00.000Z'], // DST: Mon 08:00 CEST
    ['2027-12-31T08:00:00Z', 'SCHEDULED:2027-12-31', '2027-12-31T08:00:00.000Z'], // Friday: not deferred
    ['2028-01-01T11:00:00Z', 'SCHEDULED:2028-01-01', '2028-01-03T07:00:00.000Z'], // year boundary
  ];
  for (const [instant, slot, eligible] of cases) {
    const s = services(at(instant));
    await s.cron.ensureRun(at(instant));
    const r = await one(`SELECT "eligibleAt", status FROM notification_digest_runs WHERE "slotKey" = $1`, [slot]);
    violation('ELIGIBLE_AT', r.eligibleAt.toISOString() === eligible, `${slot}: ${r.eligibleAt.toISOString()} (expected ${eligible})`);
  }
  // Execute them at their instants (nothing left pending for later tests).
  for (const t of ['2027-03-29T06:00:00Z', '2027-12-31T08:00:00Z', '2028-01-03T07:00:00Z']) {
    const s = services(at(t));
    await s.cron.executeDueRuns(at(t));
    await drain(s, at(t));
  }
  const left = await q(`SELECT "slotKey", status FROM notification_digest_runs WHERE "slotKey" IN ('SCHEDULED:2027-03-27','SCHEDULED:2027-12-31','SCHEDULED:2028-01-01')`);
  violation('EXECUTED', left.every((r) => r.status === 'COMPLETED'), JSON.stringify(left));
});

// ── REV-069 ─────────────────────────────────────────────────────────────────
secTest('P6-DIGEST-BOUNDED-01', { area: 'notifications', sec: ['REV-069', 'R-4'], title: '6,000 alert documents across two tenants: bounded reads, every reminder delivered in segments of at most the configured size, each to its own tenant only; counters observable' }, async () => {
  await seed();
  const N_A = 3500, N_B = 2500;
  const T = at('2027-03-02T08:00:00Z');
  const ins = (tenant, owner, n, prefix) => q(
    `INSERT INTO documents (id, "docId", name, "documentTypeId", "entityType", "entityId", "fileUrl", "mimeType", "fileSize", status, "expiryDate", "tenantId", "uploadedById", "createdAt", "updatedAt")
     SELECT gen_random_uuid()::text, NULL, $1 || g, $2, 'EMPLOYEE', $3, 'p6n/bulk/' || g, 'application/pdf', 1, 'VERIFIED', '2027-02-20T00:00:00Z'::timestamptz, $4, $5, now(), now()
       FROM generate_series(1, $6) g`, [prefix, P.T_INH, owner, ids[`T_${tenant}`], ids[`U_${tenant}_HR`], n]);
  await ins('A', P.E_A, N_A, 'P6N BULK A ');
  await ins('B', P.E_B, N_B, 'P6N BULK B ');
  try {
    const s = services(T);
    // Observe every document read of the run: the batch size is the bound.
    const takes = [];
    const real = prisma.document.findMany.bind(prisma.document);
    const bind = (o, k) => (typeof o[k] === 'function' ? o[k].bind(o) : o[k]);
    s.cron.prisma = new Proxy(prisma, { get: (t, k) => (k === 'document'
      ? new Proxy(t.document, { get: (d, m) => (m === 'findMany' ? (args) => { takes.push(args?.take ?? Infinity); return real(args); } : bind(d, m)) })
      : bind(t, k)) });
    const r = await s.cron.scheduledRun(T);
    const scanTakes = [...takes];
    await drain(s, T);
    const MAX = cronMod.MAX_ITEMS_PER_EMAIL;
    violation('BOUNDED_READS', scanTakes.length >= Math.ceil((N_A + N_B) / Cron.SCAN_BATCH) && scanTakes.every((t) => t <= Cron.SCAN_BATCH), `reads: ${scanTakes.length}, max take ${Math.max(...scanTakes)}`);
    const a = await one(`SELECT email FROM users WHERE id = $1`, [ids.U_A_HR]);
    const b = await one(`SELECT email FROM users WHERE id = $1`, [ids.U_B_HR]);
    const count = (to, prefix) => s.sent.filter((m) => m.to === to).reduce((n, m) => n + (m.html.match(new RegExp(prefix, 'g')) ?? []).length, 0);
    violation('ALL_DELIVERED_A', count(a.email, 'P6N BULK A ') === N_A, `tenant A: ${count(a.email, 'P6N BULK A ')} of ${N_A}`);
    violation('ALL_DELIVERED_B', count(b.email, 'P6N BULK B ') === N_B, `tenant B: ${count(b.email, 'P6N BULK B ')} of ${N_B}`);
    violation('TENANT_ONLY', count(a.email, 'P6N BULK B ') === 0 && count(b.email, 'P6N BULK A ') === 0, 'cross-tenant rows');
    const segs = s.sent.filter((m) => m.to === a.email && m.html.includes('P6N BULK A '));
    violation('SEGMENTED', segs.length >= Math.ceil(N_A / MAX) && segs.every((m) => (m.html.match(/P6N BULK A /g) ?? []).length <= MAX), `${segs.length} segment(s); largest ${Math.max(...segs.map((m) => (m.html.match(/P6N BULK A /g) ?? []).length))} > ${MAX}?`);
    const rep = await s.cron.runReport(r.runId);
    violation('COUNTERS', rep.counters.scanned >= N_A + N_B && rep.counters.queued >= N_A + N_B && rep.delivered >= N_A + N_B && rep.remaining === 0 && rep.counters.messages >= segs.length, JSON.stringify({ ...rep.counters, delivered: rep.delivered, remaining: rep.remaining }));
  } finally {
    await q(`UPDATE documents SET "deletedAt" = now() WHERE name LIKE 'P6N BULK %'`);
  }
});

// ── REV-070 ─────────────────────────────────────────────────────────────────
secTest('P6-DIGEST-REVALIDATE-01', { area: 'notifications', sec: ['REV-070', 'TW-023'], title: 'immediately before delivery every queued reminder is re-checked: muted, archived, renewed, corrected expiry, deleted, owner moved, membership revoked, role removed, address changed → cancelled with the reason; a lookup failure retries; the valid one is delivered' }, async () => {
  await seed();
  const u = await recipient('P6N_R_RV', { on: ALL });
  const uRevoked = await recipient('P6N_R_RV_REVOKED', { on: ALL });
  const uRole = await recipient('P6N_R_RV_ROLE', { on: ALL });
  const uAddr = await recipient('P6N_R_RV_ADDR', { on: ALL });
  const E2 = await employee('P6N_EA2', { tenant: 'A', agency: 'AG_A1', firstName: 'Moving', lastName: 'Owner' });
  const D = {};
  for (const k of ['OK', 'MUTE', 'ARCH', 'RENEW', 'FIX', 'DEL', 'OWNER']) D[k] = await doc(`P6N_RV_${k}`, { owner: k === 'OWNER' ? E2 : undefined, expiry: day('2027-03-01') });
  const T = at('2027-03-09T08:00:00Z');
  await scheduledDay(T, { deliver: false });
  need((await items(D.OK, u))[0]?.status === 'QUEUED', 'the control reminder was not queued');
  await q(`UPDATE documents SET "notificationsMutedAt" = now(), "notificationsMutedById" = $2, "notificationsMuteReason" = 'P6N synthetic' WHERE id = $1`, [D.MUTE, ids.U_A_HR]);
  await q(`UPDATE documents SET "archivedAt" = now() WHERE id = $1`, [D.ARCH]);
  await doc('P6N_RV_RENEWED', { expiry: day('2028-03-01'), extra: { renewedFromId: D.RENEW } });
  await q(`UPDATE documents SET "archivedAt" = now() WHERE id = $1`, [D.RENEW]); // a renewal archives the original
  await q(`UPDATE documents SET "expiryDate" = '2027-09-01' WHERE id = $1`, [D.FIX]);
  await q(`UPDATE documents SET "deletedAt" = now() WHERE id = $1`, [D.DEL]);
  await q(`UPDATE employees SET "tenantId" = $2, "agencyId" = $3 WHERE id = $1`, [E2, ids.T_B, ids.AG_B1]);
  await q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE "userId" = $1 AND "tenantId" = $2`, [uRevoked, ids.T_A]);
  const recruiter = await one(`SELECT id FROM roles WHERE name = 'Recruiter'`);
  await q(`UPDATE users SET "roleId" = $2 WHERE id = $1`, [uRole, recruiter.id]);
  await q(`UPDATE users SET email = 'p6n.changed@phase6.test' WHERE id = $1`, [uAddr]);
  // A transient authorization lookup failure first: nothing is lost.
  const flaky = services(T, { patch: (n) => { n.channelDecision = async () => 'UNKNOWN'; } });
  await drain(flaky, T);
  violation('TRANSIENT_KEPT', (await items(D.OK, u))[0].status === 'QUEUED' && !mailsTo(flaky, 'P6N_R_RV').length, JSON.stringify((await items(D.OK, u))[0]));
  const T2 = new Date(T.getTime() + 20 * 60_000); // after the digest retry back-off
  const s = services(T2);
  await drain(s, T2);
  const reason = async (k) => { const i = (await items(D[k], u))[0]; return `${i.status}:${i.cancelReason ?? ''}`; };
  const got = {};
  for (const k of Object.keys(D)) got[k] = await reason(k);
  violation('OK_DELIVERED', got.OK === 'SENT:' && mailsWith(s, 'P6N_R_RV', 'P6N_RV_OK').length === 1, got.OK);
  violation('MUTED', got.MUTE === 'CANCELLED:DOCUMENT_MUTED', got.MUTE);
  violation('ARCHIVED', got.ARCH === 'CANCELLED:DOCUMENT_ARCHIVED', got.ARCH);
  violation('RENEWED', got.RENEW === 'CANCELLED:DOCUMENT_ARCHIVED', got.RENEW);
  violation('EXPIRY_CORRECTED', got.FIX === 'CANCELLED:LIFECYCLE_CHANGED', got.FIX);
  violation('DELETED', got.DEL === 'CANCELLED:DOCUMENT_DELETED', got.DEL);
  violation('OWNER_MOVED', ['CANCELLED:TENANT_CONFLICT', 'CANCELLED:TENANT_CHANGED'].includes(got.OWNER), got.OWNER);
  const mail = mailsTo(s, 'P6N_R_RV').map((m) => m.html).join();
  violation('NOT_IN_CONTENT', ['MUTE', 'ARCH', 'RENEW', 'FIX', 'DEL', 'OWNER'].every((k) => !has(mail, `P6N_RV_${k}`)), 'a cancelled document appears in the delivered e-mail');
  const rv = (await items(D.OK, uRevoked))[0];
  violation('MEMBERSHIP_REVOKED', rv.status === 'CANCELLED' && rv.cancelReason === 'RECIPIENT_REVOKED' && !mailsTo(s, 'P6N_R_RV_REVOKED').length, JSON.stringify(rv));
  const ro = (await items(D.OK, uRole))[0];
  violation('ROLE_REMOVED', ro.status === 'CANCELLED' && ro.cancelReason === 'RECIPIENT_REVOKED' && !mailsTo(s, 'P6N_R_RV_ROLE').length, JSON.stringify(ro));
  const ad = (await items(D.OK, uAddr))[0];
  violation('ADDRESS_CHANGED', ad.status === 'CANCELLED' && ad.cancelReason === 'RECIPIENT_INACTIVE' && !s.sent.some((m) => m.to === 'p6n.changed@phase6.test' || m.to === emailOf('P6N_R_RV_ADDR')), JSON.stringify(ad));
});

secTest('P6-INAPP-OWNERSHIP-01', { area: 'notifications', sec: ['REV-070'], title: 'the in-app scanner uses the same ownership rule: a foreign-stamped document reminds nobody; a document archived while the reminder is being created is re-checked in the creating transaction (no reminder, nothing consumed)' }, async () => {
  await seed();
  const T = at('2027-03-10T08:00:00Z');
  const foreign = await doc('P6N_INAPP_FOREIGN', { tenant: 'B', owner: P.E_A, expiry: plusDays(day('2027-03-10'), 3) }); // stamped B, owned by an A employee
  // The scanner pages by ascending id. Reach the contested row before
  // unrelated overdue fixtures consume the 30 s synchronization window.
  const racing = await doc('P6N_INAPP_RACE', { extra: { id: '00000000-0000-4000-8000-000000000048' }, expiry: plusDays(day('2027-03-10'), 3) });
  const tx = await txClient();
  let pending;
  try {
    await tx.query(`SELECT id FROM documents WHERE id = $1 FOR UPDATE`, [racing]);
    pending = services(T).notifications.checkDocumentExpiry({ now: T });
    need(await tx.waitForWaiter(30_000), 'the reminder claim did not park on the document lock');
    await tx.query(`UPDATE documents SET "archivedAt" = now() WHERE id = $1`, [racing]);
    await tx.commit();
    await pending;
  } finally { await tx.rollback(); }
  const n = async (d) => (await one(`SELECT count(*)::int n FROM notifications WHERE params->>'documentId' = $1`, [d])).n;
  const l = async (d) => (await one(`SELECT count(*)::int n FROM notification_dedup_ledger WHERE "documentId" = $1 AND channel = 'IN_APP'`, [d])).n;
  violation('FOREIGN_STAMP_SILENT', (await n(foreign)) === 0 && (await l(foreign)) === 0, `foreign-stamped: ${await n(foreign)} notification(s)`);
  violation('RECHECKED_IN_TX', (await n(racing)) === 0 && (await l(racing)) === 0, `archived during the claim: ${await n(racing)} notification(s), ${await l(racing)} key(s)`);
  // Control: the same scan reminds about an ordinary document of tenant A.
  const ctrl = await doc('P6N_INAPP_CTRL', { expiry: plusDays(day('2027-03-10'), 3) });
  await services(T).notifications.checkDocumentExpiry({ now: T });
  violation('CONTROL', (await n(ctrl)) > 0, 'the control document reminded nobody (test would pass vacuously)');
});

// ── R-3 ─────────────────────────────────────────────────────────────────────
secTest('P6-SUBJECT-CONTRACT-01', { area: 'notifications', sec: ['R-3'], title: 'contract reminders on the durable ledger: concurrent scans emit once per recipient and channel, in-app rows carry their event; a changed end date is a new lifecycle; a revoked recipient gets nothing; a queued e-mail of a changed contract is cancelled; a failed claim is retried; a pre-ledger notification is honoured' }, async () => {
  await seed();
  const u = await recipient('P6N_R_CONTRACT');
  const uRev = await recipient('P6N_R_CONTRACT_REV', { membership: 'REMOVED' });
  const T = at('2027-03-11T08:00:00Z');
  const e = await employee('P6N_EC', { tenant: 'A', agency: 'AG_A1', firstName: 'Contract', lastName: 'Ends', extra: { contractEndDate: plusDays(T, 10) } });
  const rows = async (user) => q(`SELECT "eventType", params FROM notifications WHERE "relatedEntityId" = $1 AND "userId" = $2 AND "titleKey" LIKE 'events.employeeContract%' ORDER BY "createdAt"`, [e, user]);
  const keys = async (user, ch) => (await one(`SELECT count(*)::int n FROM notification_subject_ledger WHERE "subjectType" = 'CONTRACT' AND "subjectId" = $1 AND "recipientUserId" = $2 AND channel = $3`, [e, user, ch])).n;
  await Promise.all([services(T).notifications.checkEmployeeContracts({ now: T }), services(T).notifications.checkEmployeeContracts({ now: T })]);
  const r1 = await rows(u);
  violation('ONCE_PER_RECIPIENT', r1.length === 1 && r1[0].eventType === 'EMPLOYEE_CONTRACT_EXPIRING' && r1[0].params.tierDays === 14, JSON.stringify(r1));
  violation('BOTH_CHANNELS_ONCE', (await keys(u, 'IN_APP')) === 1 && (await keys(u, 'EMAIL')) === 1, `${await keys(u, 'IN_APP')} / ${await keys(u, 'EMAIL')}`);
  violation('REVOKED_NOTHING', (await rows(uRev)).length === 0 && (await keys(uRev, 'IN_APP')) === 0, 'a removed member was reminded');
  await services(T).notifications.checkEmployeeContracts({ now: T });
  violation('NO_REPEAT', (await rows(u)).length === 1, `${(await rows(u)).length} rows after a second scan`);
  // A queued e-mail of a contract whose end date then changes is cancelled at delivery.
  const ob = await one(`SELECT o.id FROM notification_subject_ledger l JOIN notification_email_outbox o ON o.id::text = l."outboxId" WHERE l."subjectId" = $1 AND l."recipientUserId" = $2 AND l.channel = 'EMAIL'`, [e, u]);
  await q(`UPDATE employees SET "contractEndDate" = $2 WHERE id = $1`, [e, plusDays(T, 12)]);
  const s = services(T);
  await drain(s, T);
  const st = await one(`SELECT status, "lastError" FROM notification_email_outbox WHERE id = $1`, [ob.id]);
  violation('QUEUED_EMAIL_CANCELLED', st.status === 'CANCELLED' && /SUBJECT_INELIGIBLE/.test(st.lastError ?? ''), JSON.stringify(st));
  // The changed end date is a new lifecycle: reminded again at its tier.
  await services(T).notifications.checkEmployeeContracts({ now: T });
  violation('NEW_LIFECYCLE', (await rows(u)).length === 2, `${(await rows(u)).length} rows`);
  // A failed claim (error inside the transaction) is rolled back and retried.
  const e2 = await employee('P6N_EC2', { tenant: 'A', agency: 'AG_A1', firstName: 'Contract', lastName: 'Retry', extra: { contractEndDate: plusDays(T, 6) } });
  const failing = services(T, { patch: (n) => { n.subjectStillValid = async () => { throw new Error('synthetic transient failure'); }; } });
  await failing.notifications.checkEmployeeContracts({ now: T });
  const c = async () => (await one(`SELECT count(*)::int n FROM notification_subject_ledger WHERE "subjectId" = $1 AND "recipientUserId" = $2`, [e2, u])).n;
  violation('FAILURE_NOT_CONSUMED', (await c()) === 0, `${await c()} key(s) after a failed claim`);
  await services(T).notifications.checkEmployeeContracts({ now: T });
  violation('RETRIED', (await c()) === 2, `${await c()} key(s) after the retry`);
  // Cut-over: a pre-ledger notification of the same tier is honoured (no second reminder).
  const e3 = await employee('P6N_EC3', { tenant: 'A', agency: 'AG_A1', firstName: 'Contract', lastName: 'Legacy', extra: { contractEndDate: plusDays(T, 25) } });
  const end3 = ymd(plusDays(T, 25));
  await q(`INSERT INTO notifications (id, "userId", title, message, "titleKey", "messageKey", params, type, channel, "relatedEntity", "relatedEntityId", "tenantId", "createdAt")
           VALUES ($1, $2, 'Contract expiring soon', 'legacy', 'events.employeeContractExpiring.title', 'events.employeeContractExpiring.body', $3::jsonb, 'WARNING', 'in_app', 'EMPLOYEE', $4, $5, now())`,
    [p2id('P6N_LEGACY_NOTIF'), u, JSON.stringify({ tierDays: 30, contractEndDate: end3 }), e3, ids.T_A]);
  await services(T).notifications.checkEmployeeContracts({ now: T });
  const legacy = await q(`SELECT 1 FROM notifications WHERE "relatedEntityId" = $1 AND "userId" = $2`, [e3, u]);
  violation('LEGACY_HONOURED', legacy.length === 1 && (await one(`SELECT count(*)::int n FROM notification_subject_ledger WHERE "subjectId" = $1 AND "recipientUserId" = $2 AND channel = 'IN_APP'`, [e3, u])).n === 1, `${legacy.length} notification(s)`);
  // Ended: once, interval 0; a terminated employee's ended contract reminds nobody.
  const e4 = await employee('P6N_EC4', { tenant: 'A', agency: 'AG_A1', firstName: 'Contract', lastName: 'Ended', extra: { contractEndDate: plusDays(T, -1) } });
  const e5 = await employee('P6N_EC5', { tenant: 'A', agency: 'AG_A1', firstName: 'Contract', lastName: 'Terminated', status: 'TERMINATED', extra: { contractEndDate: plusDays(T, -1) } });
  await services(T).notifications.checkEmployeeContracts({ now: T });
  await services(plusDays(T, 1)).notifications.checkEmployeeContracts({ now: plusDays(T, 1) });
  const ended = await q(`SELECT "eventType" FROM notifications WHERE "relatedEntityId" = $1 AND "userId" = $2`, [e4, u]);
  violation('ENDED_ONCE', ended.length === 1 && ended[0].eventType === 'EMPLOYEE_CONTRACT_ENDED', JSON.stringify(ended));
  violation('TERMINATED_SILENT', (await q(`SELECT 1 FROM notifications WHERE "relatedEntityId" = $1`, [e5])).length === 0, 'a terminated employee was reminded');
});

secTest('P6-SUBJECT-WORKFLOW-01', { area: 'notifications', sec: ['R-3'], title: 'workflow deadline reminders on the durable ledger: concurrent scans emit once per responsible user; a rescheduled deadline is a new lifecycle; a completed stage or withdrawn assignment reminds nobody and its queued e-mail is cancelled' }, async () => {
  await seed();
  const u = await recipient('P6N_R_WF');
  const T = at('2027-03-12T08:00:00Z');
  const wf = await workflowWith('P6N_WF', 'A', [{ name: 'Screening' }]);
  await q(`INSERT INTO workflow_stage_users ("stageId", "userId", role) VALUES ($1, $2, 'RESPONSIBLE')`, [wf.stages[0], u]);
  const mk = async (label, deadline) => {
    const cand = await applicant(label, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Flow', lastName: label.slice(-4) });
    const asg = p2id(`${label}_ASG`); const prg = p2id(`${label}_PRG`);
    await q(`INSERT INTO candidate_workflow_assignments (id, "candidateId", "workflowId", status, "tenantId") VALUES ($1, $2, $3, 'ACTIVE', $4) ON CONFLICT DO NOTHING`, [asg, cand, wf.id, ids.T_A]);
    await q(`INSERT INTO candidate_stage_progress (id, "assignmentId", "stageId", status, "slaDeadline", "updatedAt") VALUES ($1, $2, $3, 'IN_PROGRESS', $4, now()) ON CONFLICT DO NOTHING`, [prg, asg, wf.stages[0], deadline]);
    return { cand, asg, prg };
  };
  const w1 = await mk('P6N_WF_ONE', new Date(T.getTime() + 3 * 3600_000));
  const notes = async (prg) => q(`SELECT "eventType", params FROM notifications WHERE "userId" = $1 AND params->>'progressId' = $2 ORDER BY "createdAt"`, [u, prg]);
  await Promise.all([services(T).notifications.checkPipelineDeadlines({ now: T }), services(T).notifications.checkPipelineDeadlines({ now: T })]);
  const n1 = await notes(w1.prg);
  violation('ONCE', n1.length === 1 && n1[0].eventType === 'PIPELINE_DEADLINE_NEAR' && n1[0].params.tierHours === 4, JSON.stringify(n1));
  await q(`UPDATE candidate_stage_progress SET "slaDeadline" = $2 WHERE id = $1`, [w1.prg, new Date(T.getTime() + 2 * 3600_000)]);
  await services(T).notifications.checkPipelineDeadlines({ now: T });
  violation('RESCHEDULED_NEW_LIFECYCLE', (await notes(w1.prg)).length === 2, `${(await notes(w1.prg)).length} reminder(s)`);
  // Queued e-mail, then the stage completes → cancelled at delivery; withdrawn assignment → nothing.
  const w2 = await mk('P6N_WF_DONE', new Date(T.getTime() + 20 * 3600_000));
  await services(T).notifications.checkPipelineDeadlines({ now: T });
  const ob = await one(`SELECT o.id FROM notification_subject_ledger l JOIN notification_email_outbox o ON o.id::text = l."outboxId" WHERE l."subjectId" = $1 AND l."recipientUserId" = $2`, [w2.prg, u]);
  need(ob, 'no workflow e-mail was queued');
  await q(`UPDATE candidate_stage_progress SET status = 'COMPLETED', "completedAt" = now() WHERE id = $1`, [w2.prg]);
  const s = services(T); await drain(s, T);
  const st = await one(`SELECT status, "lastError" FROM notification_email_outbox WHERE id = $1`, [ob.id]);
  violation('CLOSED_CANCELLED', st.status === 'CANCELLED' && /SUBJECT_INELIGIBLE/.test(st.lastError ?? ''), JSON.stringify(st));
  const w3 = await mk('P6N_WF_WITHDRAWN', new Date(T.getTime() + 3 * 3600_000));
  await q(`UPDATE candidate_workflow_assignments SET status = 'WITHDRAWN' WHERE id = $1`, [w3.asg]);
  await services(T).notifications.checkPipelineDeadlines({ now: T });
  violation('WITHDRAWN_SILENT', (await notes(w3.prg)).length === 0, 'a withdrawn assignment was reminded');
});

// ── Manual operations (REV-067) ─────────────────────────────────────────────
secTest('P6-DIGEST-SEND-ALL-AUTH-01', { area: 'notifications', sec: ['REV-067', 'BD-01'], title: 'Send All needs a SUPER PlatformAdmin (OPERATOR / tenant admin → 403), is refused while another runs (409) and is audited; Send Me consumes no scheduled reminder' }, async () => {
  await seed();
  need(!readEnvFile().RESEND_API_KEY, 'an e-mail delivery key is configured — refusing to call Send All');
  const level = await one(`SELECT level::text FROM platform_admins WHERE "userId" = $1`, [ids.U_PLATFORM]);
  need(level?.level === 'SUPER', 'the fixture platform admin is not SUPER');
  for (const who of ['U_PA_OPERATOR', 'U_A_ADMIN', 'U_A_HR'].filter((w) => ids[w])) {
    const r = await api('POST', '/notifications/admin/document-digest/send-all', { token: await tokenFor(who) });
    violation('NOT_SUPER_DENIED', r.status === 403, `${who}: HTTP ${r.status}`);
  }
  await q(`INSERT INTO system_settings (id, key, value, description, category, "isPublic", "updatedAt") VALUES (gen_random_uuid()::text, 'notifications.digestSendAllLock', $1, 'P6N synthetic lock', 'notifications', false, now())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify({ holder: 'p6n', until: '2099-01-01T00:00:00Z' })]);
  try {
    const busy = await api('POST', '/notifications/admin/document-digest/send-all', { token: await tokenFor('U_PLATFORM') });
    violation('LOCKED_409', busy.status === 409 && codeOf(busy) === 'NOTIFICATIONS.DIGEST_SEND_ALL_RUNNING', `HTTP ${busy.status} ${codeOf(busy)}`);
  } finally { await q(`DELETE FROM system_settings WHERE key = 'notifications.digestSendAllLock'`); }
  const ledger0 = (await one(`SELECT count(*)::int n FROM notification_dedup_ledger WHERE channel = 'EMAIL'`)).n;
  const ok = await api('POST', '/notifications/admin/document-digest/send-all', { token: await tokenFor('U_PLATFORM') });
  assertOk(ok, 'Send All as SUPER');
  const audit = await one(`SELECT action, target FROM platform_audit_logs WHERE "actorId" = $1 AND action = 'NOTIFICATIONS_DIGEST_SEND_ALL' ORDER BY "createdAt" DESC LIMIT 1`, [ids.U_PLATFORM]);
  violation('AUDITED', !!audit && typeof audit.target?.emailsSent === 'number', JSON.stringify(audit));
  violation('LOCK_RELEASED', (await q(`SELECT 1 FROM system_settings WHERE key = 'notifications.digestSendAllLock'`)).length === 0, 'the Send All lock was left behind');
  const me = await api('POST', '/notifications/admin/document-digest/send-me', { token: await tokenFor('U_PA_OPERATOR') });
  violation('SEND_ME_OPERATOR', me.status === 200 || me.status === 201, `HTTP ${me.status}`);
  violation('MANUAL_NOT_CONSUMING', (await one(`SELECT count(*)::int n FROM notification_dedup_ledger WHERE channel = 'EMAIL'`)).n === ledger0, 'a manual digest consumed scheduled reminders');
  const runs = await api('GET', '/notifications/admin/document-digest/runs', { token: await tokenFor('U_PA_OPERATOR') });
  violation('RUNS_OBSERVABLE', runs.status === 200 && Array.isArray(payloadOf(runs)) && payloadOf(runs).some((r) => r.slotKey && 'remaining' in r), `HTTP ${runs.status}`);
});

// ── REV-071 ─────────────────────────────────────────────────────────────────
async function platformNoteRace(label, mutate, restore) {
  const cand = await applicant(label, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Plat', lastName: label.slice(-4) });
  const token = await tokenFor('U_PA_OPERATOR');
  const mk = await api('POST', '/profile-notes', { token, body: { ownerType: 'CANDIDATE', ownerId: cand, text: `p6 synthetic note ${label}` } });
  assertOk(mk, 'platform operator creates a note');
  const nid = payloadOf(mk).id;
  const before = await one(`SELECT text, "updatedAt" FROM profile_notes WHERE id = $1`, [nid]);
  const tx = await txClient();
  let r;
  try {
    await tx.query(`SELECT id FROM applicants WHERE id = $1 FOR UPDATE`, [cand]);
    const pending = api('PATCH', `/profile-notes/${nid}`, { token, body: { text: 'p6 synthetic edited after the authority changed' } });
    need(await tx.waitForWaiter(), 'the note edit did not park on the owner row lock');
    await mutate();
    await tx.commit();
    r = await pending;
  } finally {
    await tx.rollback();
    await restore();
  }
  const unchanged = JSON.stringify(await one(`SELECT text, "updatedAt" FROM profile_notes WHERE id = $1`, [nid])) === JSON.stringify(before);
  return { r, unchanged, nid, token };
}
secTest('P6-PLATFORM-DOWNGRADE-01', { area: 'auth', sec: ['REV-071', 'BD-01'], title: 'a PlatformAdmin downgraded below the operation\'s level while its write waits is refused inside the transaction (403 AUTH.PLATFORM_AUTHORITY_REVOKED); nothing changes; restored, the same edit succeeds' }, async () => {
  const pa = ids.U_PA_OPERATOR;
  const { r, unchanged, nid, token } = await platformNoteRace('P6N_PA_DOWN',
    () => q(`UPDATE platform_admins SET level = 'SUPPORT' WHERE "userId" = $1`, [pa]),
    () => q(`UPDATE platform_admins SET level = 'OPERATOR' WHERE "userId" = $1`, [pa]));
  violation('DOWNGRADE_REFUSED', r.status === 403 && codeOf(r) === 'AUTH.PLATFORM_AUTHORITY_REVOKED', `HTTP ${r.status} ${codeOf(r)}`);
  violation('NOTE_UNCHANGED', unchanged, 'the note was changed');
  const ok = await api('PATCH', `/profile-notes/${nid}`, { token, body: { text: 'p6 synthetic edit with authority restored' } });
  violation('CONTROL', ok.status === 200, `HTTP ${ok.status} ${codeOf(ok)}`);
});

secTest('P6-PLATFORM-REMOVED-01', { area: 'auth', sec: ['REV-071', 'BD-01'], title: 'a PlatformAdmin row removed while the write waits: refused inside the transaction (403); nothing changes' }, async () => {
  const pa = ids.U_PA_OPERATOR;
  const saved = await one(`SELECT * FROM platform_admins WHERE "userId" = $1`, [pa]);
  const { r, unchanged } = await platformNoteRace('P6N_PA_GONE',
    () => q(`DELETE FROM platform_admins WHERE "userId" = $1`, [pa]),
    () => q(`INSERT INTO platform_admins (id, "userId", level, "grantedBy", "grantedAt") VALUES ($1, $2, $3::"PlatformAdminLevel", $4, $5) ON CONFLICT ("userId") DO NOTHING`, [saved.id, pa, saved.level, saved.grantedBy, saved.grantedAt]));
  violation('REMOVAL_REFUSED', r.status === 403 && codeOf(r) === 'AUTH.PLATFORM_AUTHORITY_REVOKED', `HTTP ${r.status} ${codeOf(r)}`);
  violation('NOTE_UNCHANGED', unchanged, 'the note was changed');
  assert.ok(true);
});
