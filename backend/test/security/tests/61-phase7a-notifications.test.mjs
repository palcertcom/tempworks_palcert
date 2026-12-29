// Phase 7A — Package C: notifications.
//
//   BD-08 (approved 2026-12-05) — company data in a notification needs a
//     current membership of that company plus the permission there; platform
//     authority gives no automatic blanket access. Covered for the scheduled /
//     Send Me digest by 35-… P3-DIGEST-PLATFORM-01; here for Send All (C5),
//     which runs the same per-recipient computation.
//   REV-076 — a scheduled EXPIRING_SOON reminder is revalidated at delivery
//     against the CURRENT interval configuration (type override, else global
//     default): an interval removed between scan and delivery → CONFIG_CHANGED.
//   C3 — the Phase 5 system_settings key
//     notifications.documentDigestDeferredUntil is adopted ONCE as a durable
//     digest run; an invalid value is left in place and reported.
//
// Synthetic data only; no e-mail is sent (the e-mail service is stubbed and
// refuses to run with a delivery key configured).
import { after, before } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, violation, need } from '../lib/harness.mjs';
import { ids } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { backendRequire, BACKEND_DIR, dbUrl, readEnvFile, DIST_DIR } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

const dist = (p) => import(pathToFileURL(join(DIST_DIR, 'src', p)).href);
let Cron; let Notifications; let Email; let elig; let pool; let prisma;
const LEGACY = 'notifications.documentDigestDeferredUntil';

before(async () => {
  ({ DocumentDigestCron: Cron } = await dist('notifications/document-digest.cron.js'));
  ({ NotificationsService: Notifications } = await dist('notifications/notifications.service.js'));
  ({ EmailService: Email } = await dist('email/email.service.js'));
  elig = await dist('notifications/document-reminder-eligibility.js');
  await one('SELECT 1'); // fixture database identity (marker + guard) before Prisma connects
  const { Pool } = backendRequire('pg');
  const { PrismaPg } = backendRequire('@prisma/adapter-pg');
  const { PrismaClient } = backendRequire('@prisma/client');
  pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 3 });
  prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
});
after(async () => {
  await q(`DELETE FROM system_settings WHERE key = $1`, [LEGACY]).catch(() => {});
  await prisma?.$disconnect().catch(() => {}); await pool?.end().catch(() => {}); await closeDb();
});

function services() {
  const config = { get: (k, dflt) => (k === 'FRONTEND_URL' ? 'https://app.p7a.example.test' : k === 'RESEND_API_KEY' ? '' : dflt) };
  const email = new Email(config);
  need(!email.apiKey, 'an e-mail delivery key is configured — refusing to run the digest');
  const mails = [];
  email.sendMail = async () => {};
  email.sendDocumentDigestEmail = async (to, _name, rows, tenantLabel) => { mails.push({ to, rows, tenantLabel }); };
  const notifications = new Notifications(prisma, undefined);
  const cron = new Cron(prisma, email, notifications, { deleteCronJob() {}, addCronJob() {} });
  return { cron, mails };
}

// ── C5: Send All does not bypass BD-08 ──────────────────────────────────────
secTest('P7A-BD08-SEND-ALL-01', { area: 'notifications', sec: ['BD-08', 'REV-067'], title: 'Send All delivers company document rows only to current, permitted members: a platform administrator without a membership receives none, a platform operator only its own company' }, async () => {
  const { cron, mails } = services();
  const r = await cron.runSendAllLocked();
  need(r, 'the Send All lock was held by another run');
  need(mails.length > 0, 'Send All produced no digest at all (the fixture has expiring documents) — the check would be vacuous');
  const to = (label) => mails.filter((m) => m.to === ids.EMAIL[label]);
  for (const label of ['U_PA_NOTENANT', 'U_PA_SUPPORT_NT']) {
    violation('BD08_NO_BLANKET_ACCESS', to(label).every((m) => m.rows.length === 0), `${label} (no company membership) received ${to(label).reduce((n, m) => n + m.rows.length, 0)} company row(s)`);
  }
  const tenantA = (await one(`SELECT name FROM tenants WHERE id = $1`, [ids.T_A])).name;
  // A single-company digest carries the company name on the e-mail, a
  // multi-company one on every row; either way only tenant A may appear.
  const labels = to('U_PA_OPERATOR').flatMap((m) => m.rows.map((row) => row.tenantLabel ?? m.tenantLabel)).filter(Boolean);
  const foreign = labels.filter((l) => l !== tenantA);
  violation('BD08_MEMBERSHIP_REQUIRED', foreign.length === 0, `platform operator (member of tenant A only) received rows labelled ${[...new Set(foreign)].join(', ')}`);
  violation('LOCK_RELEASED', (await q(`SELECT 1 FROM system_settings WHERE key = 'notifications.digestSendAllLock'`)).length === 0, 'the Send All lock was left behind');
});

// ── REV-076: delivery-time revalidation of the interval configuration ───────
secTest('P7A-REV076-CONFIG-CHANGED-01', { area: 'notifications', sec: ['REV-076'], title: 'an EXPIRING_SOON reminder whose interval is no longer configured (type override or global default changed, document re-typed) is cancelled at delivery as CONFIG_CHANGED; unchanged configuration and other events are unaffected' }, async () => {
  const now = new Date('2035-01-01T12:00:00Z');
  const doc = (override) => ({ status: 'VERIFIED', expiryDate: new Date('2035-01-20T00:00:00Z'), documentType: { expiryReminderDays: override } });
  const soon = { eventType: 'DOCUMENT_EXPIRING_SOON', expiryLifecycle: elig.lifecycleOf ? elig.lifecycleOf(new Date('2035-01-20T00:00:00Z')) : undefined, intervalDays: 30 };
  need(soon.expiryLifecycle, 'lifecycleOf is not exported by the eligibility module');
  const cases = [
    ['type override still has 30', doc([30, 7]), { globalDays: [60, 14] }, true],
    ['type override changed to [14, 7]', doc([14, 7]), { globalDays: [60, 30] }, 'CONFIG_CHANGED'],
    ['no override, global default still has 30', doc(null), { globalDays: [60, 30] }, true],
    ['no override, global default changed to [14]', doc(null), { globalDays: [14] }, 'CONFIG_CHANGED'],
  ];
  for (const [label, d, cfg, expected] of cases) {
    const r = elig.reminderStillCurrent(d, soon, now, cfg);
    const okNow = expected === true ? r.ok === true : (r.ok === false && r.reason === expected);
    violation('CONFIG_REVALIDATED', okNow, `${label}: ${JSON.stringify(r)}`);
  }
  // An expired-document reminder carries no interval of the EXPIRING_SOON list.
  const expiredDoc = { status: 'EXPIRED', expiryDate: new Date('2034-12-01T00:00:00Z'), documentType: { expiryReminderDays: [14] } };
  const exp = elig.reminderStillCurrent(expiredDoc, { eventType: 'DOCUMENT_EXPIRED', expiryLifecycle: elig.lifecycleOf(expiredDoc.expiryDate), intervalDays: 0 }, now, { globalDays: [14] });
  violation('CONFIG_REVALIDATED', exp.ok === true, `expired reminder: ${JSON.stringify(exp)}`);
  // Without the configuration (legacy callers) the check is not applied.
  const legacy = elig.reminderStillCurrent(doc([14, 7]), soon, now);
  violation('CONFIG_REVALIDATED', legacy.ok === true, `no configuration given: ${JSON.stringify(legacy)}`);
});

// ── C3: legacy weekend-deferral key ─────────────────────────────────────────
secTest('P7A-LEGACY-DEFERRAL-01', { area: 'notifications', sec: ['TW-021', 'REV-066'], title: 'the Phase 5 deferral key is adopted once as a durable digest run (key removed in the same transaction); a second pass adopts nothing; an invalid value is left in place and reported' }, async () => {
  const { cron } = services();
  // Monday 2035-03-05 08:00 Europe/Bratislava (CET) — the run takes that
  // day's SCHEDULED slot (the only form the digest-run CHECK constraint
  // admits), so the regular run of that day and the adopted one are one run.
  const until = '2035-03-05T07:00:00.000Z';
  const slot = 'SCHEDULED:2035-03-05';
  await q(`DELETE FROM notification_digest_runs WHERE "slotKey" = $1`, [slot]);
  await q(`INSERT INTO system_settings (id, key, value, description, category, "isPublic", "updatedAt") VALUES (gen_random_uuid()::text, $1, $2, 'P7A synthetic legacy deferral', 'notifications', false, now())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [LEGACY, until]);
  try {
    const first = await cron.adoptLegacyDeferral();
    violation('ADOPTED_ONCE', first.adopted === until && first.slotKey === slot, `first pass: ${JSON.stringify(first)}`);
    const run = await one(`SELECT "scheduledFor", "eligibleAt", status, phase FROM notification_digest_runs WHERE "slotKey" = $1`, [slot]);
    violation('DURABLE_RUN', !!run && run.scheduledFor.toISOString() === until && run.eligibleAt.toISOString() === until && run.status === 'PENDING', `run: ${JSON.stringify(run)}`);
    violation('KEY_REMOVED', (await q(`SELECT 1 FROM system_settings WHERE key = $1`, [LEGACY])).length === 0, 'the legacy key survived its adoption');
    const second = await cron.adoptLegacyDeferral();
    violation('ADOPTED_ONCE', second.adopted === null && !second.invalid, `second pass: ${JSON.stringify(second)}`);
    // Prisma stores scheduledFor as a UTC TIMESTAMP(3) without a zone.
    // Make the comparison independent of the fixture server's local zone.
    const atInstant = await one(`SELECT count(*)::int n FROM notification_digest_runs
      WHERE "scheduledFor" = ($1::timestamptz AT TIME ZONE 'UTC')`, [until]);
    violation('ADOPTED_ONCE', atInstant.n === 1, `expected one run for the legacy instant, got ${atInstant.n}`);
    // The regular cron of that day reuses the adopted run (one slot, one run).
    const regular = await cron.ensureRun(new Date('2035-03-05T07:30:00.000Z'));
    violation('ADOPTED_ONCE', regular?.slotKey === slot && regular.scheduledFor.toISOString() === until, `regular run of the day: ${JSON.stringify(regular)}`);
    // Invalid value: never guessed, never deleted.
    await q(`INSERT INTO system_settings (id, key, value, description, category, "isPublic", "updatedAt") VALUES (gen_random_uuid()::text, $1, 'next monday-ish', 'P7A synthetic invalid', 'notifications', false, now())`, [LEGACY]);
    const bad = await cron.adoptLegacyDeferral();
    violation('INVALID_LEFT_IN_PLACE', bad.adopted === null && bad.invalid === 'INVALID_INSTANT', `invalid value: ${JSON.stringify(bad)}`);
    violation('INVALID_LEFT_IN_PLACE', (await q(`SELECT 1 FROM system_settings WHERE key = $1`, [LEGACY])).length === 1, 'an invalid legacy value was deleted');
  } finally {
    await q(`DELETE FROM system_settings WHERE key = $1`, [LEGACY]);
    await q(`DELETE FROM notification_digest_runs WHERE "slotKey" = $1`, [slot]);
  }
});
