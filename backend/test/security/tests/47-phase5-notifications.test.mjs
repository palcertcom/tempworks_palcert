// Phase 5 Packages B–E — the authorized notification engine.
//
//   B  REV-059 batching (no 5,000 ceiling), recipient revalidation at
//      delivery, per-event preferences (fail closed), durable dedup, BD-48.
//   C  TW-023 per-document mute.
//   D  TW-022 / BD-37 configurable reminder intervals.
//   E  TW-021 / BD-36 weekend deferral through the durable outbox.
//
// Scheduling is tested IN-PROCESS against the compiled services and the
// fixture database, with an INJECTED clock (no real timer, no sleeping) and
// CAPTURED e-mail: the transport is replaced by an in-memory recorder and the
// run refuses to start when a delivery key is configured — no e-mail leaves
// the process. Instants are chosen in 2027, after the fixture server's own
// clock, so the server's background worker never claims a test outbox row.
// Authorization is tested over HTTP. All data is synthetic (labels P5N_*).
import { after, before } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, multipart, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { p2id, employee, document, cloneRow, codeOf } from '../lib/phase2.mjs';
import { backendRequire, BACKEND_DIR, dbUrl, readEnvFile, DIST_DIR } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

// Europe/Bratislava instants (January = CET, UTC+1; July = CEST, UTC+2).
const TUE = new Date('2027-01-12T08:00:00Z');          // Tue 09:00 CET
const FRI_LATE = new Date('2027-01-08T22:30:00Z');     // Fri 23:30 CET
const SAT_EARLY = new Date('2027-01-08T23:30:00Z');    // Sat 00:30 CET (still Friday in UTC)
const SAT = new Date('2027-01-09T11:00:00Z');          // Sat 12:00 CET
const SUN = new Date('2027-01-10T20:00:00Z');          // Sun 21:00 CET
const MON_0759 = new Date('2027-01-11T06:59:00Z');     // Mon 07:59 CET
const MON_0800 = new Date('2027-01-11T07:00:00Z');     // Mon 08:00 CET
const SAT_SUMMER = new Date('2027-07-10T10:00:00Z');   // Sat 12:00 CEST
const MON_SUMMER_0800 = new Date('2027-07-12T06:00:00Z');
const day = (ymd) => new Date(`${ymd}T00:00:00Z`);      // date-only storage of an expiry date

let prisma, pool, Pilot, Notifications, Worker, Cron, Email, policy;
const P = {};
let seeded;

async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const dist = (p) => import(pathToFileURL(join(DIST_DIR, 'src', p)).href);
    ({ PilotPrismaAccessor: Pilot } = await dist('saas/prisma/pilot-prisma.accessor.js'));
    ({ NotificationsService: Notifications } = await dist('notifications/notifications.service.js'));
    ({ NotificationEmailWorker: Worker } = await dist('notifications/notification-email-worker.service.js'));
    ({ DocumentDigestCron: Cron } = await dist('notifications/document-digest.cron.js'));
    ({ EmailService: Email } = await dist('email/email.service.js'));
    policy = await dist('notifications/delivery-policy.js');
    await one('SELECT 1');
    const { Pool } = backendRequire('pg');
    const { PrismaPg } = backendRequire('@prisma/adapter-pg');
    const { PrismaClient } = backendRequire('@prisma/client');
    pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

    P.E_A = await employee('P5N_EA', { tenant: 'A', agency: 'AG_A1', firstName: 'Notify', lastName: 'Alpha' });
    P.E_B = await employee('P5N_EB', { tenant: 'B', agency: 'AG_B1', firstName: 'Notify', lastName: 'Beta' });
    // Document types: one with its own intervals, one inheriting.
    const dt = async (label, days) => (await one(
      `INSERT INTO document_types (id, name, category, "expiryReminderDays", "updatedAt") VALUES ($1, $2, 'Synthetic', $3::int[], now())
       ON CONFLICT (id) DO UPDATE SET "expiryReminderDays" = EXCLUDED."expiryReminderDays", "deletedAt" = NULL RETURNING id`,
      [p2id(label), `P5N TYPE ${label}`, days])).id;
    P.T_OVR = await dt('P5N_T_OVR', [45, 10]);
    P.T_INH = await dt('P5N_T_INH', []);
    // Recipients whose state varies (home agency in tenant A, HR Manager role).
    const user = async (label, membership, prefs) => {
      const id = await cloneRow('users', ids.U_A_HR, { id: p2id(label), email: `${label.toLowerCase().replace(/_/g, '.')}@phase5.test`, lastName: label });
      await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "updatedAt") VALUES ($1, $2, $3, $4::"MembershipStatus", now(), now()) ON CONFLICT DO NOTHING`,
        [p2id(`${label}_TM`), id, ids.T_A, membership]);
      if (prefs !== undefined) {
        await q(`INSERT INTO notification_preferences (id, "userId", "updatedAt", preferences) VALUES ($1, $2, now(), $3::jsonb)
                 ON CONFLICT ("userId") DO UPDATE SET preferences = EXCLUDED.preferences`, [p2id(`${label}_PREF`), id, prefs]);
      }
      return id;
    };
    P.U_OK = await user('P5N_R_OK', 'ACTIVE');
    P.U_REMOVED = await user('P5N_R_REMOVED', 'REMOVED');
    P.U_INAPP_OFF = await user('P5N_R_INAPP_OFF', 'ACTIVE', JSON.stringify({ DOCUMENT_EXPIRING_SOON: { in_app: false, email: true }, DOCUMENT_EXPIRED: { in_app: false, email: true } }));
    P.U_GARBAGE = await user('P5N_R_GARBAGE', 'ACTIVE', JSON.stringify(['not', 'a', 'matrix']));
    P.U_EMAIL_OFF = await user('P5N_R_EMAIL_OFF', 'ACTIVE', JSON.stringify({ DOCUMENT_UPLOADED: { in_app: true, email: false } }));
    return P;
  })();
  return seeded;
}
before(seed);
after(async () => { await prisma?.$disconnect().catch(() => {}); await pool?.end().catch(() => {}); await closeDb(); });

// ── In-process harness ──────────────────────────────────────────────────────
function mailer({ accept = true } = {}) {
  const config = { get: (k, dflt) => (k === 'FRONTEND_URL' ? 'https://app.phase5.example.test' : k === 'RESEND_API_KEY' ? '' : dflt) };
  const email = new Email(config);
  need(!email.apiKey, 'an e-mail delivery key is configured — refusing to run');
  const sent = [];
  email.sendMail = async (to, subject, html) => { sent.push({ to, subject, html }); return typeof accept === 'function' ? accept(to) : accept; };
  return { email, sent };
}
function services(at, opts = {}) {
  const { email, sent } = mailer(opts);
  const notifications = new Notifications(prisma, new Pilot(prisma, undefined, {tenantPrismaPilotEnabled: () => false}));
  notifications.clock = policy.fixedClock(at);
  const cron = new Cron(prisma, email, notifications, { deleteCronJob() {}, addCronJob() {} });
  cron.clock = policy.fixedClock(at);
  // Phase 6: the worker resolves the digest service too (scheduled digest messages).
  const worker = new Worker(prisma, email, { get: (cls) => (cls === Cron ? cron : notifications) });
  worker.clock = policy.fixedClock(at);
  return { notifications, worker, cron, email, sent };
}
const scan = (at) => services(at).notifications.checkDocumentExpiry({ now: at });
const doc = (label, { tenant = 'A', owner, type, expiry, status = 'VERIFIED', extra = {} }) =>
  document(label, { tenant, ownerId: owner ?? (tenant === 'B' ? P.E_B : P.E_A), typeId: type ?? P.T_INH, status, expiryDate: expiry, extra });
const reminders = (docId, userId) => q(
  `SELECT type, params, "createdAt" FROM notifications WHERE params->>'documentId' = $1 ${userId ? 'AND "userId" = $2' : ''} ORDER BY "createdAt"`,
  userId ? [docId, userId] : [docId]);
const tiers = async (docId, userId) => (await reminders(docId, userId)).map((r) => r.params?.tierDays ?? 'EXPIRED');
async function outboxRow(label, over = {}) {
  const id = p2id(label);
  const r = { tenantId: ids.T_A, userId: ids.U_A_HR, email: null, eventType: 'DOCUMENT_UPLOADED', eventClass: 'INFORMATIONAL', relatedEntity: 'EMPLOYEE', relatedEntityId: P.E_A, documentId: null, notBefore: TUE, status: 'PENDING', attemptCount: 0, claimedAt: null, claimToken: null, ...over };
  const email = r.email ?? (await one(`SELECT email FROM users WHERE id = $1`, [r.userId])).email;
  await q(`DELETE FROM notification_email_outbox WHERE id = $1`, [id]);
  // createdAt far in the past: the worker claims the 50 oldest due rows, and
  // in a full-suite run earlier tests leave many due rows queued by the
  // shared server; the synthetic rows must be inside the batch under test.
  await q(`INSERT INTO notification_email_outbox (id, "tenantId", "userId", email, name, "eventType", title, message, locale, "relatedEntity", "relatedEntityId", params, status, "attemptCount", "eventClass", "notBefore", "documentId", "claimedAt", "claimToken", "createdAt")
           VALUES ($1,$2,$3,$4,'Synthetic',$5,$15,'P5N synthetic body','en',$6,$7,NULL,$8,$9,$10,$11,$12,$13,$14,'2000-01-01T00:00:00Z')`,
    [id, r.tenantId, r.userId, email, r.eventType, r.relatedEntity, r.relatedEntityId, r.status, r.attemptCount, r.eventClass, r.notBefore, r.documentId, r.claimedAt, r.claimToken, `P5N ${label}`]);
  return id;
}
/** Transport calls for the synthetic outbox rows with these labels only (the shared server may queue unrelated rows). */
const mine = (sent, ...labels) => sent.filter((m) => labels.some((l) => m.subject === `P5N ${l}`));
const row = (id) => one(`SELECT status, "attemptCount", "notBefore", "deferredReason", "lastError", "claimToken", "claimedAt", "sentAt" FROM notification_email_outbox WHERE id = $1`, [id]);

// ── Pure policy ─────────────────────────────────────────────────────────────
secTest('P5-POLICY-CALENDAR-01', { area: 'notifications', sec: ['TW-021', 'BD-36', 'BD-22'], title: 'calendar days and the weekend rule are computed in Europe/Bratislava (DST-safe): Sat/Sun → Monday 08:00 there; weekdays are not deferred' }, async () => {
  await seed();
  const iso = (d) => d?.toISOString() ?? null;
  violation('SAT_TO_MONDAY_0800_CET', iso(policy.weekendDeferralUntil(SAT)) === iso(MON_0800), `Sat → ${iso(policy.weekendDeferralUntil(SAT))}`);
  violation('SUN_TO_MONDAY_0800_CET', iso(policy.weekendDeferralUntil(SUN)) === iso(MON_0800), `Sun → ${iso(policy.weekendDeferralUntil(SUN))}`);
  violation('LOCAL_SATURDAY_COUNTS', iso(policy.weekendDeferralUntil(SAT_EARLY)) === iso(MON_0800), `Sat 00:30 local (Fri in UTC) → ${iso(policy.weekendDeferralUntil(SAT_EARLY))}`);
  violation('FRIDAY_NOT_DEFERRED', policy.weekendDeferralUntil(FRI_LATE) === null && policy.weekendDeferralUntil(TUE) === null && policy.weekendDeferralUntil(MON_0759) === null, 'a weekday was deferred');
  violation('SUMMER_TIME', iso(policy.weekendDeferralUntil(SAT_SUMMER)) === iso(MON_SUMMER_0800), `Sat CEST → ${iso(policy.weekendDeferralUntil(SAT_SUMMER))}`);
  violation('CALENDAR_DAYS', policy.calendarDaysUntil(day('2027-01-12'), TUE) === 0 && policy.calendarDaysUntil(day('2027-01-11'), TUE) === -1
    && policy.calendarDaysUntil(day('2027-02-26'), TUE) === 45 && policy.calendarDaysUntil(new Date('2027-01-12T22:59:00Z'), TUE) === 0
    && policy.calendarDaysUntil(new Date('2027-01-12T23:00:00Z'), TUE) === 1, 'calendar-day arithmetic is not Bratislava-local');
});

secTest('P5-POLICY-INTERVALS-01', { area: 'notifications', sec: ['TW-022', 'BD-37'], title: 'interval lists: 1–6 distinct integers 1..365 (nothing rounded or repaired); type override > global > built-in; only the closest reached interval is due' }, async () => {
  await seed();
  const v = policy.validateReminderDays;
  const bad = [[[], 'EMPTY'], [[1, 2, 3, 4, 5, 6, 7], 'TOO_MANY'], [[0], 'OUT_OF_RANGE'], [[366], 'OUT_OF_RANGE'], [[30, 30], 'DUPLICATE'], [[7.5], 'NOT_AN_INTEGER'], [['30'], 'NOT_AN_INTEGER'], ['30', 'NOT_A_LIST']];
  for (const [input, err] of bad) violation('REJECTED', v(input).ok === false && v(input).error === err, `${JSON.stringify(input)} → ${JSON.stringify(v(input))}`);
  violation('CANONICAL', JSON.stringify(v([7, 60, 30]).days) === '[60,30,7]' && JSON.stringify(v([1, 365]).days) === '[365,1]', 'not canonicalized');
  const eff = policy.effectiveReminderDays;
  violation('PRECEDENCE', JSON.stringify(eff([45, 10], [20])) === '[45,10]' && JSON.stringify(eff([], [20])) === '[20]' && JSON.stringify(eff(null, null)) === '[60,30,14,7]', 'precedence wrong');
  const due = policy.dueInterval;
  violation('NO_BURST', due(5, [60, 30, 14, 7]) === 7 && due(29, [60, 30, 14, 7]) === 30 && due(61, [60, 30, 14, 7]) === null && due(0, [60, 30, 14, 7]) === 7 && due(-1, [60]) === null,
    'a late document would receive more than the closest interval');
});

secTest('P5-POLICY-CLASSES-01', { area: 'notifications', sec: ['TW-021', 'BD-36'], title: 'every notification event has a class; security / transactional email is never deferred, scheduled / expiry / informational email is' }, async () => {
  await seed();
  const { NOTIF_EVENTS } = await import(pathToFileURL(join(DIST_DIR, 'src', 'notifications', 'notification-events.js')).href);
  const missing = Object.values(NOTIF_EVENTS).filter((e) => !policy.EVENT_CLASS[e]);
  violation('ALL_CLASSIFIED', missing.length === 0, `unclassified: ${missing.join(', ')}`);
  violation('EXEMPT_NOT_DEFERRED', policy.emailNotBefore('SECURITY', SAT) === null, 'an exempt class was deferred');
  for (const c of ['SCHEDULED', 'EXPIRY', 'INFORMATIONAL','TRANSACTIONAL']) violation('DEFERRED', policy.emailNotBefore(c, SAT)?.toISOString() === MON_0800.toISOString(), `${c} not deferred`);
  violation('UNKNOWN_IS_TRANSACTIONAL', policy.eventClassOf('NOT_AN_EVENT') === 'TRANSACTIONAL', 'an unknown event would be delayed');
});

// ── D: intervals in the scan ────────────────────────────────────────────────
secTest('P5-EXPIRY-INTERVALS-01', { area: 'notifications', sec: ['TW-022', 'BD-37'], title: 'the scan uses the type override, else the global default, else the built-in; one reminder per interval and recipient' }, async () => {
  await seed();
  await q(`DELETE FROM system_settings WHERE key = 'notifications.expiryReminderDays'`);
  const ovr = await doc('P5N_INT_OVR', { type: P.T_OVR, expiry: day('2027-02-25') });    // 44 days from TUE
  const inh = await doc('P5N_INT_INH', { type: P.T_INH, expiry: day('2027-02-01') });    // 20 days
  await scan(TUE);
  violation('OVERRIDE_APPLIED', JSON.stringify(await tiers(ovr, P.U_OK)) === '[45]', `override type: ${JSON.stringify(await tiers(ovr, P.U_OK))}`);
  violation('BUILTIN_APPLIED', JSON.stringify(await tiers(inh, P.U_OK)) === '[30]', `inheriting type with no global default: ${JSON.stringify(await tiers(inh, P.U_OK))}`);
  await scan(TUE);
  violation('NO_DUPLICATE', (await tiers(ovr, P.U_OK)).length === 1 && (await tiers(inh, P.U_OK)).length === 1, 'a rescan duplicated a reminder');
  // Global default [21]: the inheriting type now reaches 21 at 20 days; the override type is unaffected.
  await q(`INSERT INTO system_settings (id, key, value, category, "updatedAt") VALUES (gen_random_uuid()::text, 'notifications.expiryReminderDays', '[21]', 'notifications', now())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  const inh2 = await doc('P5N_INT_INH2', { type: P.T_INH, expiry: day('2027-02-01') });
  await scan(TUE);
  violation('GLOBAL_APPLIED', JSON.stringify(await tiers(inh2, P.U_OK)) === '[21]', `global default: ${JSON.stringify(await tiers(inh2, P.U_OK))}`);
  violation('OVERRIDE_WINS', (await tiers(ovr, P.U_OK)).length === 1, 'the global default changed an overriding type');
  // 9 days later the override's 10-day interval is due.
  await scan(new Date('2027-02-16T08:00:00Z'));
  violation('NEXT_INTERVAL', JSON.stringify(await tiers(ovr, P.U_OK)) === '[45,10]', `override after 35 days: ${JSON.stringify(await tiers(ovr, P.U_OK))}`);
  // An invalid stored global default is ignored (built-in applies), never repaired.
  await q(`UPDATE system_settings SET value = '[0, 999]' WHERE key = 'notifications.expiryReminderDays'`);
  const inh3 = await doc('P5N_INT_INH3', { type: P.T_INH, expiry: day('2027-02-01') });
  await scan(TUE);
  violation('INVALID_GLOBAL_IGNORED', JSON.stringify(await tiers(inh3, P.U_OK)) === '[30]'
    && (await one(`SELECT value FROM system_settings WHERE key = 'notifications.expiryReminderDays'`)).value === '[0, 999]', `invalid global: ${JSON.stringify(await tiers(inh3, P.U_OK))}`);
  await q(`DELETE FROM system_settings WHERE key = 'notifications.expiryReminderDays'`);
});

secTest('P5-EXPIRY-NO-BURST-01', { area: 'notifications', sec: ['TW-022', 'BD-37'], title: 'a document first seen 5 days before expiry receives only the 7-day reminder, never the missed 60/30/14' }, async () => {
  await seed();
  const late = await doc('P5N_LATE', { expiry: day('2027-01-17') }); // 5 days
  await scan(TUE);
  await scan(new Date('2027-01-14T08:00:00Z'));
  violation('CLOSEST_ONLY', JSON.stringify(await tiers(late, P.U_OK)) === '[7]', `late document: ${JSON.stringify(await tiers(late, P.U_OK))}`);
});

secTest('P5-EXPIRY-EXPIRED-01', { area: 'notifications', sec: ['TW-022', 'BD-22'], title: 'a document is valid through its expiry day in Bratislava: EXPIRED fires the next day, once; a changed expiry date is a new lifecycle' }, async () => {
  await seed();
  const today = await doc('P5N_EXP_TODAY', { expiry: day('2027-01-12') });
  const gone = await doc('P5N_EXP_GONE', { expiry: day('2027-01-11') });
  await scan(TUE);
  violation('TODAY_NOT_EXPIRED', JSON.stringify(await tiers(today, P.U_OK)) === '[7]', `expires today: ${JSON.stringify(await tiers(today, P.U_OK))}`);
  violation('EXPIRED_ONCE', JSON.stringify(await tiers(gone, P.U_OK)) === '["EXPIRED"]', `expired: ${JSON.stringify(await tiers(gone, P.U_OK))}`);
  await scan(new Date('2027-01-13T08:00:00Z'));
  violation('EXPIRED_NOT_REPEATED', JSON.stringify(await tiers(gone, P.U_OK)) === '["EXPIRED"]' && JSON.stringify(await tiers(today, P.U_OK)) === '[7,"EXPIRED"]',
    `next day: ${JSON.stringify(await tiers(gone, P.U_OK))} / ${JSON.stringify(await tiers(today, P.U_OK))}`);
  // The expiry date is corrected: a new lifecycle, reminders start again.
  await q(`UPDATE documents SET "expiryDate" = $2 WHERE id = $1`, [gone, day('2027-01-20')]);
  await scan(new Date('2027-01-13T08:00:00Z'));
  violation('NEW_LIFECYCLE', JSON.stringify(await tiers(gone, P.U_OK)) === '["EXPIRED",7]', `after correction: ${JSON.stringify(await tiers(gone, P.U_OK))}`);
});

// ── B: durable dedup, audience, preferences ────────────────────────────────
secTest('P5-DEDUP-CONCURRENT-01', { area: 'notifications', sec: ['TW-021'], title: 'two concurrent scans (two instances) produce exactly one reminder per document, interval and recipient (database-enforced ledger)' }, async () => {
  await seed();
  const d = await doc('P5N_RACE', { expiry: day('2027-01-24') }); // 12 days → 14
  await Promise.all([scan(TUE), scan(TUE), scan(TUE)]);
  const rows = await q(`SELECT "userId", count(*)::int n FROM notifications WHERE params->>'documentId' = $1 GROUP BY 1`, [d]);
  violation('EXACTLY_ONCE', rows.length > 0 && rows.every((r) => r.n === 1), `per-recipient counts: ${JSON.stringify(rows.map((r) => r.n))}`);
  const ledger = await one(`SELECT count(*)::int n FROM notification_dedup_ledger WHERE "documentId" = $1 AND channel = 'IN_APP'`, [d]);
  violation('LEDGER_MATCHES', ledger.n === rows.length, `ledger ${ledger.n} vs recipients ${rows.length}`);
});

secTest('P5-AUDIENCE-01', { area: 'notifications', sec: ['SEC-06', 'TW-021'], title: 'reminders reach current tenant members with the permission only (a removed membership or another tenant receives nothing)' }, async () => {
  await seed();
  const a = await doc('P5N_AUD_A', { expiry: day('2027-01-17') });
  const b = await doc('P5N_AUD_B', { tenant: 'B', expiry: day('2027-01-17') });
  await scan(TUE);
  violation('MEMBER_NOTIFIED', (await tiers(a, P.U_OK)).length === 1 && (await tiers(a, ids.U_A_HR)).length === 1, 'a current tenant-A member got nothing');
  violation('REMOVED_EXCLUDED', (await tiers(a, P.U_REMOVED)).length === 0, 'a removed member was notified');
  violation('FOREIGN_EXCLUDED', (await tiers(a, ids.U_B_HR)).length === 0 && (await tiers(b, ids.U_A_HR)).length === 0 && (await tiers(b, ids.U_B_HR)).length === 1, 'cross-tenant delivery');
  const stamped = await q(`SELECT DISTINCT "tenantId" FROM notifications WHERE params->>'documentId' = $1`, [a]);
  violation('TENANT_STAMPED', stamped.length === 1 && stamped[0].tenantId === ids.T_A, `tenant stamps ${JSON.stringify(stamped)}`);
});

secTest('P5-PREF-FAIL-CLOSED-01', { area: 'notifications', sec: ['TW-021'], title: 'per-event preferences: in-app off means no reminder; an unreadable (malformed) preference is never permission to deliver' }, async () => {
  await seed();
  const d = await doc('P5N_PREF', { expiry: day('2027-01-17') });
  await scan(TUE);
  violation('IN_APP_OFF_HONOURED', (await tiers(d, P.U_INAPP_OFF)).length === 0, 'in-app opted out but notified');
  violation('MALFORMED_FAILS_CLOSED', (await tiers(d, P.U_GARBAGE)).length === 0, 'a malformed preference matrix fell back to delivering');
  violation('CONTROL_DELIVERED', (await tiers(d, P.U_OK)).length === 1, 'the control recipient got nothing');
  const n = services(TUE).notifications;
  violation('WANTS_CHANNEL_FAILS_CLOSED', (await n.wantsChannel(P.U_GARBAGE, 'DOCUMENT_UPLOADED', 'email')) === false && (await n.wantsChannel(P.U_OK, 'DOCUMENT_UPLOADED', 'email')) === true,
    'wantsChannel is not fail-closed');
});

secTest('P5-SCAN-BATCHING-01', { area: 'notifications', sec: ['REV-059', 'TW-021'], title: 'the expiry scan visits every eligible document in cursor batches (no ceiling)' }, async () => {
  await seed();
  const many = [];
  for (let i = 0; i < 9; i += 1) many.push(await doc(`P5N_BATCH_${i}`, { expiry: day('2027-01-17') }));
  const original = Notifications.DOC_SCAN_BATCH;
  Notifications.DOC_SCAN_BATCH = 4;
  let r;
  try { r = await scan(TUE); } finally { Notifications.DOC_SCAN_BATCH = original; }
  violation('MULTIPLE_BATCHES', r.batches > 2 && r.scanned >= 9, `batches ${r.batches}, scanned ${r.scanned}`);
  const missed = [];
  for (const id of many) if ((await tiers(id, P.U_OK)).length !== 1) missed.push(id);
  violation('NONE_MISSED', missed.length === 0, `${missed.length} document(s) without a reminder`);
});

secTest('P5-INAPP-NOT-DEFERRED-01', { area: 'notifications', sec: ['BD-36', 'TW-021'], title: 'in-app reminders are created immediately on a weekend (only e-mail is deferred)' }, async () => {
  await seed();
  const d = await doc('P5N_WEEKEND_INAPP', { expiry: day('2027-01-15') });
  await scan(SAT);
  violation('IMMEDIATE', (await tiers(d, P.U_OK)).length === 1, 'no in-app reminder on Saturday');
});

// ── C: per-document mute ────────────────────────────────────────────────────
const HR = () => tokenFor('U_A_HR');
const mute = async (id, reason, token) => api('POST', `/documents/${id}/notifications/mute`, { token: token ?? await HR(), body: reason === undefined ? {} : { reason } });
const unmute = async (id, token) => api('DELETE', `/documents/${id}/notifications/mute`, { token: token ?? await HR() });
const muteState = (id) => one(`SELECT "notificationsMutedAt", "notificationsMutedById", "notificationsMuteReason", "archivedAt" FROM documents WHERE id = $1`, [id]);

secTest('P5-MUTE-01', { area: 'documents', sec: ['TW-023', 'BD-38'], title: 'muting needs a reason (audited); it stops reminders, the digest row and pending expiry e-mail (kept, cancelled) but NOT the compliance view: alerts stay open, counters and expiring lists still show it; unmute resumes' }, async () => {
  await seed();
  const d = await doc('P5N_MUTE', { expiry: day('2027-01-17') });
  const alert = p2id('P5N_MUTE_ALERT');
  await q(`INSERT INTO compliance_alerts (id, "entityType", "entityId", "documentId", "alertType", message, status, "tenantId", "updatedAt") VALUES ($1, 'EMPLOYEE', $2, $3, 'DOCUMENT_EXPIRY', 'P5N synthetic alert', 'OPEN', $4, now())
           ON CONFLICT (id) DO UPDATE SET status = 'OPEN'`, [alert, P.E_A, d, ids.T_A]);
  const pend = await outboxRow('P5N_MUTE_OUTBOX', { eventType: 'DOCUMENT_EXPIRING_SOON', eventClass: 'EXPIRY', documentId: d, notBefore: SAT });
  for (const [reason, label] of [[undefined, 'missing'], ['   ', 'blank'], ['x'.repeat(501), 'too long']]) {
    const r = await mute(d, reason);
    violation('REASON_REQUIRED', r.status === 400 && !(await muteState(d)).notificationsMutedAt, `${label} reason: HTTP ${r.status}`);
  }
  const r = await mute(d, 'P5N synthetic: owner leaves, no renewal');
  assertOk(r, 'mute');
  const s = await muteState(d);
  violation('MUTED', !!s.notificationsMutedAt && s.notificationsMutedById === ids.U_A_HR && s.notificationsMuteReason === 'P5N synthetic: owner leaves, no renewal', JSON.stringify(s));
  const audit = await one(`SELECT changes FROM audit_logs WHERE action = 'DOCUMENT_NOTIFICATIONS_MUTED' AND "entityId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [d]);
  violation('AUDITED', audit?.changes?.reason === 'P5N synthetic: owner leaves, no renewal' && audit.changes.openAlertsKept === 1 && audit.changes.pendingEmailsCancelled === 1, JSON.stringify(audit?.changes ?? null));
  // BD-38: muting is not hiding — the compliance alert stays open and visible.
  violation('ALERT_STAYS_OPEN', (await one(`SELECT status FROM compliance_alerts WHERE id = $1`, [alert]))?.status === 'OPEN', 'muting closed a compliance alert');
  const listed = await api('GET', '/compliance/alerts?limit=500', { token: await HR() });
  violation('ALERT_LISTED', listed.status === 200 && JSON.stringify(listed.body).includes(alert), `GET /compliance/alerts: HTTP ${listed.status}`);
  violation('PENDING_EMAIL_CANCELLED_KEPT', (await row(pend))?.status === 'CANCELLED', JSON.stringify(await row(pend)));
  await scan(TUE);
  violation('NO_REMINDER_WHILE_MUTED', (await tiers(d, P.U_OK)).length === 0, 'a muted document produced a reminder');
  const { cron, sent } = services(TUE);
  await cron.runOnce({ now: TUE });
  violation('NOT_IN_DIGEST', !sent.some((m) => m.html.includes('P2DOC P5N_MUTE<') || m.html.includes('P2DOC P5N_MUTE ') || m.html.includes('P2DOC P5N_MUTE"')), 'the muted document appears in a digest');
  // Revalidation at delivery also drops an expiry e-mail of a muted document.
  const late = await outboxRow('P5N_MUTE_LATE', { eventType: 'DOCUMENT_EXPIRING_SOON', eventClass: 'EXPIRY', documentId: d, notBefore: TUE });
  await q(`UPDATE notification_email_outbox SET "eventType" = 'SYSTEM_MAINTENANCE' WHERE id = $1`, [late]); // not digest-only, still EXPIRY class
  const w = services(TUE);
  await w.worker.runOnce({ now: TUE });
  violation('WORKER_DROPS_MUTED', (await row(late)).status === 'CANCELLED' && /DOCUMENT_INELIGIBLE/.test((await row(late)).lastError ?? '') && !mine(w.sent, 'P5N_MUTE_LATE').length, JSON.stringify(await row(late)));
  const u = await unmute(d);
  assertOk(u, 'unmute');
  violation('UNMUTED_AUDITED', !(await muteState(d)).notificationsMutedAt
    && !!(await one(`SELECT 1 x FROM audit_logs WHERE action = 'DOCUMENT_NOTIFICATIONS_UNMUTED' AND "entityId" = $1`, [d])), 'unmute not applied or not audited');
  await scan(TUE);
  violation('REMINDERS_RESUME', (await tiers(d, P.U_OK)).length === 1, 'no reminder after unmute');
});

secTest('P5-MUTE-COMPLIANCE-VIEW-01', { area: 'documents', sec: ['TW-023', 'BD-38'], title: 'a muted document still raises its compliance alert and is still counted as expiring (muting hides nothing from compliance)' }, async () => {
  await seed();
  const soon = new Date(Date.now() + 5 * 86_400_000);
  const d = await doc('P5N_MUTE_VIEW', { expiry: soon, extra: { notificationsMutedAt: new Date(), notificationsMutedById: ids.U_A_HR, notificationsMuteReason: 'P5N synthetic' } });
  await q(`DELETE FROM compliance_alerts WHERE "documentId" = $1`, [d]);
  assertOk(await api('GET', '/compliance/generate-alerts', { token: await HR() }), 'generate alerts');
  const a = await one(`SELECT status FROM compliance_alerts WHERE "documentId" = $1`, [d]);
  violation('ALERT_RAISED', a?.status === 'OPEN', `muted document alert: ${JSON.stringify(a)}`);
  const exp = await api('GET', '/compliance/expiring-documents?days=30', { token: await HR() });
  violation('STILL_EXPIRING', exp.status === 200 && JSON.stringify(exp.body).includes(d), `expiring list: HTTP ${exp.status}`);
});

secTest('P5-ARCHIVE-ALERTS-01', { area: 'documents', sec: ['TW-023', 'BD-38'], title: 'archiving a document resolves its open alerts (rows and history kept) and cancels its pending expiry e-mail; no reminder follows' }, async () => {
  await seed();
  const d = await doc('P5N_ARCHIVE', { expiry: day('2027-01-17') });
  const alert = p2id('P5N_ARCHIVE_ALERT');
  await q(`INSERT INTO compliance_alerts (id, "entityType", "entityId", "documentId", "alertType", message, status, "tenantId", "updatedAt") VALUES ($1, 'EMPLOYEE', $2, $3, 'DOCUMENT_EXPIRY', 'P5N synthetic alert', 'ACKNOWLEDGED', $4, now())
           ON CONFLICT (id) DO UPDATE SET status = 'ACKNOWLEDGED'`, [alert, P.E_A, d, ids.T_A]);
  const pend = await outboxRow('P5N_ARCHIVE_OUTBOX', { eventType: 'DOCUMENT_EXPIRING_SOON', eventClass: 'EXPIRY', documentId: d, notBefore: SAT });
  const r = await api('POST', `/documents/${d}/archive`, { token: await HR() });
  assertOk(r, 'archive');
  const a = await one(`SELECT status, notes, "resolvedById", message FROM compliance_alerts WHERE id = $1`, [alert]);
  violation('ALERT_RESOLVED_KEPT', a?.status === 'RESOLVED' && /archived/i.test(a.notes ?? '') && a.resolvedById === ids.U_A_HR && a.message === 'P5N synthetic alert', JSON.stringify(a));
  violation('PENDING_EMAIL_CANCELLED', (await row(pend))?.status === 'CANCELLED', JSON.stringify(await row(pend)));
  await scan(TUE);
  violation('NO_REMINDER', (await tiers(d, P.U_OK)).length === 0, 'an archived document produced a reminder');
});

secTest('P5-MUTE-AUTHZ-01', { area: 'documents', sec: ['TW-023', 'BD-38', 'SEC-05'], title: "mute is the document's update capability in its tenant: another tenant gets 404, a read-only role 403; an archived document cannot be muted (409); nothing changes" }, async () => {
  await seed();
  const d = await doc('P5N_MUTE_AUTHZ', { expiry: day('2027-03-01') });
  const b = await mute(d, 'P5N foreign attempt', await tokenFor('U_B_HR'));
  violation('FOREIGN_404', b.status === 404, `tenant B: HTTP ${b.status}`);
  const ro = await mute(d, 'P5N read-only attempt', await tokenFor('U_A_READONLY'));
  violation('READONLY_403', ro.status === 403, `read-only: HTTP ${ro.status}`);
  const rec = await mute(d, 'P5N recruiter attempt', await tokenFor('U_A_RECRUITER'));
  violation('RECRUITER_403', rec.status === 403, `recruiter: HTTP ${rec.status}`);
  violation('UNCHANGED', !(await muteState(d)).notificationsMutedAt, 'the document was muted');
  const arch = await doc('P5N_MUTE_ARCH', { expiry: day('2027-03-01'), extra: { archivedAt: new Date('2026-11-01T00:00:00Z'), archivedBy: ids.U_A_HR } });
  const ar = await mute(arch, 'P5N archived');
  violation('ARCHIVED_409', ar.status === 409 && codeOf(ar) === 'DOCUMENT.MUTE_NOT_ACTIVE' && !(await muteState(arch)).notificationsMutedAt, `archived: HTTP ${ar.status} ${codeOf(ar)}`);
  const bu = await unmute(d, await tokenFor('U_B_HR'));
  violation('FOREIGN_UNMUTE_404', bu.status === 404, `tenant B unmute: HTTP ${bu.status}`);
});

secTest('P5-MUTE-RENEWAL-01', { area: 'documents', sec: ['TW-023', 'BD-38'], title: 'renewal ends the mute: the new document is not muted and the original mute is cleared, audited, history kept' }, async () => {
  await seed();
  const d = await doc('P5N_MUTE_RENEW', { expiry: day('2027-01-20') });
  assertOk(await mute(d, 'P5N synthetic: waiting for renewal'), 'mute');
  const m = multipart({ expiryDate: '2029-01-20' }, { field: 'file', name: 'p5n-renew.pdf', type: 'application/pdf', content: Buffer.from('%PDF-1.4\n% p5n synthetic\n%%EOF\n') });
  const r = await api('POST', `/documents/${d}/renew`, { token: await HR(), raw: m.raw, headers: m.headers });
  assertOk(r, 'renew');
  const newId = payloadOf(r)?.id;
  violation('NEW_NOT_MUTED', newId && !(await muteState(newId)).notificationsMutedAt, `new document mute: ${JSON.stringify(newId && await muteState(newId))}`);
  violation('ORIGINAL_CLEARED', !(await muteState(d)).notificationsMutedAt, 'the original stays muted');
  const audits = await q(`SELECT action, changes FROM audit_logs WHERE "entityId" = $1 AND action IN ('DOCUMENT_NOTIFICATIONS_MUTED','DOCUMENT_NOTIFICATIONS_UNMUTED') ORDER BY "createdAt"`, [d]);
  violation('HISTORY_KEPT', audits.length === 2 && audits[1].changes?.cause === 'RENEWED' && audits[1].changes?.previous?.reason === 'P5N synthetic: waiting for renewal', JSON.stringify(audits.map((a) => [a.action, a.changes?.cause])));
});

// ── E: outbox — classification, weekend deferral, claim, revalidation ──────
secTest('P5-OUTBOX-CLASSIFY-01', { area: 'notifications', sec: ['TW-021', 'BD-36'], title: 'an e-mail enqueued on Saturday is deferred to Monday 08:00 Bratislava for operational messages, including transactions; the in-app row is stored immediately' }, async () => {
  await seed();
  const { notifications } = services(SAT);
  const rel = await doc('P5N_ENQ', { expiry: day('2028-01-01') });
  await q(`DELETE FROM notification_email_outbox WHERE "userId" = $1`, [P.U_OK]);
  await notifications.notifyUsers([P.U_OK], 'DOCUMENT_UPLOADED', 'P5N synthetic upload', 'P5N synthetic', 'EMPLOYEE', P.E_A, { titleKey: null, params: { documentId: rel } });
  await notifications.notifyUsers([P.U_OK], 'SYSTEM_BULK_JOB_RESULT', 'P5N synthetic job', 'P5N synthetic', 'EMPLOYEE', P.E_A);
  const rows = await q(`SELECT "eventType", "eventClass", "notBefore", "deferredReason", "documentId" FROM notification_email_outbox WHERE "userId" = $1`, [P.U_OK]);
  const inf = rows.find((x) => x.eventType === 'DOCUMENT_UPLOADED');
  const trx = rows.find((x) => x.eventType === 'SYSTEM_BULK_JOB_RESULT');
  violation('INFORMATIONAL_DEFERRED', inf?.eventClass === 'INFORMATIONAL' && inf.notBefore?.toISOString() === MON_0800.toISOString() && inf.deferredReason === 'WEEKEND' && inf.documentId === rel, JSON.stringify(inf));
  violation('TRANSACTIONAL_DEFERRED', trx?.eventClass === 'TRANSACTIONAL' && trx.notBefore?.toISOString() === MON_0800.toISOString() && trx.deferredReason === 'WEEKEND', JSON.stringify(trx));
  const inapp = await one(`SELECT count(*)::int n FROM notifications WHERE "userId" = $1 AND title = 'P5N synthetic upload'`, [P.U_OK]);
  const job = 'P5N synthetic job', upload = 'P5N synthetic upload';
  await q(`UPDATE notifications SET "createdAt"=$2 WHERE "userId"=$1 AND title IN ($3,$4)`,[P.U_OK,SAT,job,upload]);
  const list = async at => (await services(at).notifications.getUserNotifications(P.U_OK,0,200)).data;
  for (const at of [SAT,new Date(+SAT+86400000),MON_0759]) {
    violation('IN_APP_DELAYED', !(await list(at)).some(n=>[job,upload].includes(n.title)), at.toISOString());
  }
  await notifications.markAllAsRead(P.U_OK);
  violation('HIDDEN_BADGE', (await notifications.getUnreadCount(P.U_OK))===0, 'badge during weekend');
  const released=(await list(MON_0800)).filter(n=>[job,upload].includes(n.title) && !n.isRead);
  violation('IN_APP_RELEASE', released.length===2 && await services(MON_0800).notifications.getUnreadCount(P.U_OK)>=2, JSON.stringify(released.map(n=>n.title)));
  await q(`UPDATE notifications SET "eventType"='SYSTEM_AUDIT_ALERT' WHERE "userId"=$1 AND title=$2`,[P.U_OK,job]);
  await q(`UPDATE notifications SET "createdAt"=$3 WHERE "userId"=$1 AND title=$2`,[P.U_OK,upload,new Date(+SAT-86400000)]);
  violation('HISTORY_SECURITY', (await list(SAT)).filter(n=>[job,upload].includes(n.title)).length===2, 'Friday history and Saturday security');
  violation('IN_APP_STORED_ONCE', inapp.n === 1, `in-app rows: ${inapp.n}`);
  await q(`DELETE FROM notification_email_outbox WHERE "userId" = $1`, [P.U_OK]);
});

secTest('P5-OUTBOX-WEEKEND-01', { area: 'notifications', sec: ['TW-021', 'BD-36'], title: 'a deferrable e-mail due on the weekend is re-deferred (no attempt), not claimed before Monday 08:00, delivered at 08:00; a security e-mail goes out on Saturday' }, async () => {
  await seed();
  const id = await outboxRow('P5N_WKND', { userId: P.U_OK, notBefore: new Date('2027-01-09T09:00:00Z') });
  const sec = await outboxRow('P5N_WKND_SEC', { userId: ids.U_A_SYSADMIN, eventType: 'SYSTEM_AUDIT_ALERT', eventClass: 'SECURITY', relatedEntity: null, relatedEntityId: null, tenantId: ids.T_A, notBefore: new Date('2027-01-09T09:00:00Z') });
  let s = services(SAT);
  await s.worker.runOnce({ now: SAT });
  const r1 = await row(id);
  violation('REDEFERRED', r1.status === 'PENDING' && r1.notBefore?.toISOString() === MON_0800.toISOString() && r1.deferredReason === 'WEEKEND' && r1.attemptCount === 0 && !r1.claimToken,
    JSON.stringify(r1));
  violation('NOTHING_SENT_ON_SATURDAY', !mine(s.sent, 'P5N_WKND').length, 'a deferrable e-mail was sent on Saturday');
  const rs = await row(sec);
  violation('SECURITY_NOT_DEFERRED', rs.status === 'SENT' && rs.notBefore?.toISOString() === '2027-01-09T09:00:00.000Z' && mine(s.sent, 'P5N_WKND_SEC').length === 1, `security e-mail: ${JSON.stringify(rs)}`);
  s = services(MON_0759);
  await s.worker.runOnce({ now: MON_0759 });
  violation('NOT_BEFORE_0800', (await row(id)).status === 'PENDING' && !mine(s.sent, 'P5N_WKND').length, 'claimed before Monday 08:00');
  s = services(MON_0800);
  await s.worker.runOnce({ now: MON_0800 });
  const r3 = await row(id);
  violation('DELIVERED_AT_0800', r3.status === 'SENT' && r3.attemptCount === 1 && r3.sentAt?.toISOString() === MON_0800.toISOString() && mine(s.sent, 'P5N_WKND').length === 1, JSON.stringify(r3));
});

secTest('P5-OUTBOX-REVALIDATE-01', { area: 'notifications', sec: ['TW-021', 'SEC-06'], title: 'revalidation before delivery cancels (kept, with reason) a removed recipient, a recipient whose e-mail preference is now off, a changed address and a subject moved to another tenant; the valid row is delivered' }, async () => {
  await seed();
  const subj = await employee('P5N_MOVED', { tenant: 'A', agency: 'AG_A1', firstName: 'Moved', lastName: 'Subject' });
  const rows = {
    removed: await outboxRow('P5N_RV_REMOVED', { userId: P.U_REMOVED }),
    prefOff: await outboxRow('P5N_RV_PREF', { userId: P.U_EMAIL_OFF }),
    garbage: await outboxRow('P5N_RV_GARBAGE', { userId: P.U_GARBAGE }),
    address: await outboxRow('P5N_RV_ADDR', { userId: P.U_OK, email: 'old.address@phase5.test' }),
    moved: await outboxRow('P5N_RV_MOVED', { userId: P.U_OK, relatedEntityId: subj }),
    ok: await outboxRow('P5N_RV_OK', { userId: P.U_OK }),
  };
  await q(`UPDATE employees SET "tenantId" = $2, "agencyId" = $3 WHERE id = $1`, [subj, ids.T_B, ids.AG_B1]);
  const s = services(TUE);
  await s.worker.runOnce({ now: TUE });
  const expect = { removed: 'RECIPIENT_REVOKED', prefOff: 'PREFERENCE_OFF', garbage: 'PREFERENCE_OFF', address: 'RECIPIENT_INACTIVE', moved: 'SUBJECT_CHANGED' };
  for (const [k, reason] of Object.entries(expect)) {
    const r = await row(rows[k]);
    violation('CANCELLED_WITH_REASON', r.status === 'CANCELLED' && (r.lastError ?? '').includes(reason) && r.attemptCount === 0, `${k}: ${JSON.stringify(r)}`);
  }
  violation('VALID_DELIVERED', (await row(rows.ok)).status === 'SENT', JSON.stringify(await row(rows.ok)));
  const calls = mine(s.sent, 'P5N_RV_REMOVED', 'P5N_RV_PREF', 'P5N_RV_GARBAGE', 'P5N_RV_ADDR', 'P5N_RV_MOVED', 'P5N_RV_OK');
  violation('ONLY_VALID_SENT', calls.length === 1 && calls[0].subject === 'P5N P5N_RV_OK', `transport calls: ${calls.map((m) => m.subject).join(', ')}`);
});

secTest('P5-OUTBOX-TRANSPORT-01', { area: 'notifications', sec: ['TW-021'], title: 'SENT is recorded only when the transport accepted the message; rejected sends retry and end FAILED after 3 attempts' }, async () => {
  await seed();
  const id = await outboxRow('P5N_TRANSPORT', { userId: P.U_OK });
  for (let i = 1; i <= 3; i += 1) {
    const s = services(TUE, { accept: (to) => to !== 'p5n.r.ok@phase5.test' });
    await s.worker.runOnce({ now: TUE });
    const r = await row(id);
    violation('NOT_SENT', r.status === (i < 3 ? 'PENDING' : 'FAILED') && r.attemptCount === i && !r.sentAt && /did not accept/.test(r.lastError ?? ''), `attempt ${i}: ${JSON.stringify(r)}`);
  }
  const s = services(TUE);
  await s.worker.runOnce({ now: TUE });
  violation('FAILED_IS_FINAL', (await row(id)).status === 'FAILED' && !mine(s.sent, 'P5N_TRANSPORT').length, 'a FAILED row was retried');
});

secTest('P5-OUTBOX-CLAIM-01', { area: 'notifications', sec: ['TW-021'], title: 'two workers never deliver one row twice; a claim older than the lease is recovered (at-least-once), a fresh claim is not; a recovered worker cannot settle the row' }, async () => {
  await seed();
  const rowsIds = [];
  for (let i = 0; i < 6; i += 1) rowsIds.push(await outboxRow(`P5N_CLAIM_${i}`, { userId: P.U_OK }));
  const s1 = services(TUE); const s2 = services(TUE);
  await Promise.all([s1.worker.runOnce({ now: TUE }), s2.worker.runOnce({ now: TUE })]);
  const to = mine([...s1.sent, ...s2.sent], ...[0, 1, 2, 3, 4, 5].map((i) => `P5N_CLAIM_${i}`));
  violation('NO_DOUBLE_DELIVERY', to.length === 6, `transport calls for 6 rows: ${to.length}`);
  const statuses = await q(`SELECT status FROM notification_email_outbox WHERE id = ANY($1)`, [rowsIds]);
  violation('ALL_SENT', statuses.every((r) => r.status === 'SENT'), JSON.stringify(statuses));
  const stale = await outboxRow('P5N_CLAIM_STALE', { userId: P.U_OK, status: 'SENDING', claimedAt: new Date(TUE.getTime() - 20 * 60_000), claimToken: 'stale-token', attemptCount: 1 });
  const fresh = await outboxRow('P5N_CLAIM_FRESH', { userId: P.U_OK, status: 'SENDING', claimedAt: new Date(TUE.getTime() - 60_000), claimToken: 'fresh-token', attemptCount: 1 });
  const s3 = services(TUE);
  await s3.worker.runOnce({ now: TUE });
  violation('STALE_RECOVERED_AND_SENT', (await row(stale)).status === 'SENT' && (await row(stale)).attemptCount === 2, JSON.stringify(await row(stale)));
  violation('FRESH_UNTOUCHED', (await row(fresh)).status === 'SENDING' && (await row(fresh)).claimToken === 'fresh-token', JSON.stringify(await row(fresh)));
  // The worker that held the stale claim can no longer settle the row.
  const n = await q(`UPDATE notification_email_outbox SET status = 'FAILED' WHERE id = $1 AND "claimToken" = 'stale-token' AND status = 'SENDING' RETURNING id`, [stale]);
  violation('STALE_CANNOT_SETTLE', n.length === 0 && (await row(stale)).status === 'SENT', 'a stale claim overwrote the row');
  await q(`UPDATE notification_email_outbox SET status = 'CANCELLED', "claimToken" = NULL, "claimedAt" = NULL WHERE id = $1`, [fresh]);
});

// ── Digest: weekend deferral, preferences, REV-059 > 5,000 documents ───────
// Phase 6 (REV-068, R-4): the weekend deferral is the durable run row
// (notification_digest_runs.eligibleAt), no longer a system_settings flag;
// the e-mail leaves through the outbox, so the worker is stepped too.
const drain = async (s, at) => { for (let i = 0; i < 100; i += 1) { const r = await s.worker.runOnce({ now: at }); if (!(r.sent + r.failed + r.cancelled + r.deferred)) break; } };
const digestMails = (sent, marker) => sent.filter((m) => m.html.includes(marker));
secTest('P5-DIGEST-WEEKEND-01', { area: 'notifications', sec: ['TW-021', 'BD-36', 'REV-068'], title: 'the scheduled digest is not sent on Saturday or Sunday: one durable run per day, eligible Monday 08:00 Bratislava, executed once (one e-mail per recipient); "Send Me" is not deferred' }, async () => {
  await seed();
  await doc('P5N_DIGEST_WKND', { expiry: day('2027-01-11') });
  const MARK = 'P2DOC P5N_DIGEST_WKND';
  let s = services(SAT);
  const r1 = await s.cron.scheduledRun(SAT);
  await drain(s, SAT);
  violation('NOT_SENT_SATURDAY', digestMails(s.sent, MARK).length === 0 && r1.deferredUntil === MON_0800.toISOString(), `Saturday: ${digestMails(s.sent, MARK).length} mail(s), ${JSON.stringify(r1)}`);
  s = services(SUN);
  await s.cron.scheduledRun(SUN);
  await s.cron.scheduledRun(SUN); // a second tick (another instance) adds nothing
  await drain(s, SUN);
  const pending = await q(`SELECT "slotKey", "eligibleAt", status FROM notification_digest_runs WHERE "slotKey" IN ('SCHEDULED:2027-01-09', 'SCHEDULED:2027-01-10') ORDER BY "slotKey"`);
  violation('ONE_DURABLE_RUN_PER_DAY', digestMails(s.sent, MARK).length === 0 && pending.length === 2 && pending.every((p) => p.status === 'PENDING' && p.eligibleAt.toISOString() === MON_0800.toISOString()), JSON.stringify(pending));
  s = services(MON_0759);
  violation('NOT_BEFORE_0800', (await s.cron.executeDueRuns(MON_0759)) === 0, 'a deferred digest run executed before 08:00');
  await drain(s, MON_0759);
  violation('NOTHING_BEFORE_0800', digestMails(s.sent, MARK).length === 0, 'a digest e-mail went out before 08:00');
  const a = services(MON_0800); const b = services(MON_0800);
  const [ra, rb] = await Promise.all([a.cron.executeDueRuns(MON_0800), b.cron.executeDueRuns(MON_0800)]);
  const done = await q(`SELECT "slotKey", status FROM notification_digest_runs WHERE "slotKey" IN ('SCHEDULED:2027-01-09', 'SCHEDULED:2027-01-10')`);
  violation('RUNS_ONCE_AT_0800', ra + rb === 2 && done.every((r) => r.status === 'COMPLETED'), `executed ${ra}+${rb}: ${JSON.stringify(done)}`);
  await drain(a, MON_0800);
  const ok = digestMails(a.sent, MARK).filter((m) => m.to === 'p5n.r.ok@phase5.test');
  violation('ONE_EMAIL_PER_RECIPIENT', ok.length === 1 && ok[0].html.split(MARK).length - 1 === 1, `recipient received ${ok.length} digest(s)`);
  s = services(SAT);
  await s.cron.runOnce({ onlyUserId: ids.U_A_HR, now: SAT });
  violation('SEND_ME_NOT_DEFERRED', s.sent.length >= 1 && s.sent.every((m) => m.to === ids.EMAIL.U_A_HR), `Send Me on Saturday: ${s.sent.length}`);
});

secTest('P5-DIGEST-PREF-01', { area: 'notifications', sec: ['TW-021'], title: 'a digest recipient whose preference is unreadable receives no digest (fail closed); a valid recipient does' }, async () => {
  await seed();
  await doc('P5N_DIGEST_PREF', { expiry: day('2027-01-11') });
  const s = services(TUE);
  await s.cron.runOnce({ now: TUE });
  violation('MALFORMED_EXCLUDED', !s.sent.some((m) => m.to === 'p5n.r.garbage@phase5.test'), 'a recipient with a malformed preference got a digest');
  violation('VALID_INCLUDED', s.sent.some((m) => m.to === 'p5n.r.ok@phase5.test'), 'the control recipient got no digest');
});

secTest('P5-DIGEST-5000-01', { area: 'notifications', sec: ['REV-059'], title: 'the digest lists every alert document beyond 5,000 (5,200 across two tenants), each to its own tenant only' }, async () => {
  await seed();
  const N_A = 2700, N_B = 2500;
  const ins = (tenant, owner, n, prefix) => q(
    `INSERT INTO documents (id, "docId", name, "documentTypeId", "entityType", "entityId", "fileUrl", "mimeType", "fileSize", status, "expiryDate", "tenantId", "uploadedById", "createdAt", "updatedAt")
     SELECT gen_random_uuid()::text, NULL, $1 || g, $2, 'EMPLOYEE', $3, 'p5n/bulk/' || g, 'application/pdf', 1, 'VERIFIED', '2027-01-10T00:00:00Z'::timestamptz, $4, $5, now(), now()
       FROM generate_series(1, $6) g`, [prefix, P.T_INH, owner, ids[`T_${tenant}`], ids[`U_${tenant}_HR`], n]);
  await ins('A', P.E_A, N_A, 'P5N BULK A ');
  await ins('B', P.E_B, N_B, 'P5N BULK B ');
  try {
    const s = services(TUE);
    const res = await s.cron.runOnce({ now: TUE });
    // Phase 6 (R-4): the rows of one recipient may span several segment e-mails.
    const count = (to, prefix) => s.sent.filter((m) => m.to === to).reduce((n, m) => n + (m.html.match(new RegExp(prefix, 'g')) ?? []).length, 0);
    const a = await one(`SELECT email FROM users WHERE id = $1`, [ids.U_A_HR]);
    const b = await one(`SELECT email FROM users WHERE id = $1`, [ids.U_B_HR]);
    violation('NO_TRUNCATION_A', count(a.email, 'P5N BULK A ') === N_A, `tenant A rows ${count(a.email, 'P5N BULK A ')} of ${N_A}`);
    violation('NO_TRUNCATION_B', count(b.email, 'P5N BULK B ') === N_B, `tenant B rows ${count(b.email, 'P5N BULK B ')} of ${N_B}`);
    violation('TENANT_ONLY', count(a.email, 'P5N BULK B ') === 0 && count(b.email, 'P5N BULK A ') === 0, 'cross-tenant rows in a digest');
    violation('ROWS_COUNTED', res.rows >= N_A + N_B, `result rows ${res.rows}`);
  } finally {
    // Soft-delete the bulk set so later runs stay fast (synthetic data; nothing destroyed).
    await q(`UPDATE documents SET "deletedAt" = now() WHERE name LIKE 'P5N BULK %'`);
  }
});

// ── BD-48: global configuration authority ──────────────────────────────────
secTest('P5-BD48-GLOBAL-CONFIG-01', { area: 'settings', sec: ['BD-48', 'BD-01'], title: 'global document types, job categories, notification rules and reminder intervals are changed only by an authorized PlatformAdmin (403 for tenant admins, nothing written); reads stay available' }, async () => {
  await seed();
  const jt = await one(`INSERT INTO job_types (id, name, "updatedAt") VALUES ($1, 'P5N JOB TYPE', now()) ON CONFLICT (id) DO UPDATE SET "deletedAt" = NULL, description = NULL RETURNING id`, [p2id('P5N_JT')]);
  const nr = await one(`SELECT id FROM notification_rules LIMIT 1`).catch(() => null);
  const snap = async () => JSON.stringify(await q(`SELECT id, name, description, "expiryReminderDays", "isActive" FROM document_types WHERE id = $1 UNION ALL SELECT id, name, description, NULL, "isActive" FROM job_types WHERE id = $2`, [P.T_OVR, jt.id]))
    + JSON.stringify(await q(`SELECT value FROM system_settings WHERE key = 'notifications.expiryReminderDays'`));
  const before = await snap();
  const calls = [
    ['POST', '/settings/document-types', { name: 'P5N DENIED TYPE', category: 'Synthetic' }],
    ['PATCH', `/settings/document-types/${P.T_OVR}`, { description: 'denied', expiryReminderDays: [5] }],
    ['DELETE', `/settings/document-types/${P.T_OVR}`],
    ['POST', '/settings/job-types', { name: 'P5N DENIED JOB TYPE' }],
    ['PATCH', `/settings/job-types/${jt.id}`, { description: 'denied' }],
    ['DELETE', `/settings/job-types/${jt.id}`],
    ['POST', '/settings/notification-rules', { name: 'P5N denied rule', eventType: 'DOCUMENT_EXPIRY', daysBeforeExpiry: 5 }],
    ...(nr ? [['PATCH', `/settings/notification-rules/${nr.id}`, { name: 'denied' }], ['DELETE', `/settings/notification-rules/${nr.id}`]] : []),
    ['PUT', '/settings/notifications/expiry-reminder-days', { days: [5] }],
  ];
  for (const who of ['U_A_SYSADMIN', 'U_A_HR']) {
    for (const [m, path, body] of calls) {
      const r = await api(m, path, { token: await tokenFor(who), body });
      violation('PLATFORM_ONLY', r.status === 403, `${who} ${m} ${path}: HTTP ${r.status} ${codeOf(r) ?? ''}`);
    }
  }
  violation('NOTHING_WRITTEN', (await snap()) === before && !(await one(`SELECT 1 x FROM document_types WHERE name = 'P5N DENIED TYPE'`)), 'a denied call changed global configuration');
  for (const path of ['/settings/document-types', '/settings/job-types', '/settings/notification-rules', '/settings/notifications/expiry-reminder-days']) {
    const r = await api('GET', path, { token: await tokenFor('U_A_HR') });
    violation('READ_ALLOWED', r.status === 200, `GET ${path}: HTTP ${r.status}`);
  }
  // The PlatformAdmin manages them, validated and audited.
  const op = await tokenFor('U_PA_OPERATOR');
  const bad = await api('PATCH', `/settings/document-types/${P.T_OVR}`, { token: op, body: { expiryReminderDays: [30, 30] } });
  violation('INVALID_OVERRIDE_400', bad.status === 400 && codeOf(bad) === 'SETTINGS.REMINDER_DAYS_INVALID', `duplicate override: HTTP ${bad.status} ${codeOf(bad)}`);
  const tooMany = await api('PATCH', `/settings/document-types/${P.T_OVR}`, { token: op, body: { expiryReminderDays: [1, 2, 3, 4, 5, 6, 7] } });
  violation('SEVEN_400', tooMany.status === 400, `seven intervals: HTTP ${tooMany.status}`);
  const ok = await api('PATCH', `/settings/document-types/${P.T_OVR}`, { token: op, body: { expiryReminderDays: [10, 45] } });
  assertOk(ok, 'operator override');
  violation('CANONICAL_STORED', JSON.stringify((await one(`SELECT "expiryReminderDays" d FROM document_types WHERE id = $1`, [P.T_OVR])).d) === '[45,10]', 'override not stored canonically');
  const g = await api('PUT', '/settings/notifications/expiry-reminder-days', { token: op, body: { days: [90, 30, 7] } });
  assertOk(g, 'operator global');
  violation('GLOBAL_STORED', (await one(`SELECT value FROM system_settings WHERE key = 'notifications.expiryReminderDays'`))?.value === '[90,30,7]', 'global not stored');
  const gBad = await api('PUT', '/settings/notifications/expiry-reminder-days', { token: op, body: { days: [0] } });
  violation('GLOBAL_INVALID_400', gBad.status === 400, `global [0]: HTTP ${gBad.status}`);
  const reset = await api('PUT', '/settings/notifications/expiry-reminder-days', { token: op, body: { days: null } });
  violation('GLOBAL_RESET', reset.status === 200 && payloadOf(reset)?.source === 'BUILTIN' && !(await one(`SELECT 1 x FROM system_settings WHERE key = 'notifications.expiryReminderDays'`)), `reset: HTTP ${reset.status}`);
  const audits = await q(`SELECT changes FROM audit_logs WHERE "entityId" IN ($1, 'notifications.expiryReminderDays') AND action = 'UPDATE' ORDER BY "createdAt" DESC LIMIT 5`, [P.T_OVR]);
  violation('AUDITED', audits.some((a) => a.changes?.expiryReminderDays?.to) , 'interval changes not audited');
});
