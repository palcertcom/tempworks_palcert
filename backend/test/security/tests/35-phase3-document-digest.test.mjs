// Phase 3 Package E — REV-053: the daily document digest follows the shared
// BD-22 expiry rule and the tenant notification audience.
//
// The test drives the compiled DocumentDigestCron in-process against the
// fixture database (real Prisma client, real NotificationsService preference
// resolver, real EmailService template). E-mail delivery is CAPTURED: the
// EmailService transport (`sendMail`) is replaced by an in-memory recorder and
// the run aborts if a delivery API key is configured — no e-mail ever leaves
// the process. All data is synthetic (labels P3G_*).
//
// The evaluation instant is injected (runOnce({ now })) and placed around
// Bratislava midnight on the day DST starts (2026-03-29), so the server
// clock and zone (TZ=UTC in the runner) do not matter.
import { after, before } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, assert, violation, need } from '../lib/harness.mjs';
import { ids } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { p2id, employee, applicant, document, cloneRow } from '../lib/phase2.mjs';
import { backendRequire, BACKEND_DIR, dbUrl, readEnvFile } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

// 23:30 CET on Sat 28 Mar 2026 · 00:00 CET on Sun 29 Mar (DST starts 02:00) · midday CEST.
const BEFORE_MIDNIGHT = new Date('2026-03-28T22:30:00Z');
const AT_MIDNIGHT = new Date('2026-03-28T23:00:00Z');
const AFTER_DST = new Date('2026-03-29T12:00:00Z');
const FRONTEND = 'https://app.digest.example.test';

let prisma, pool, Cron, Notifications, Email;
const P = {};
const U = {};
let seeded;

async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const dist = (p) => import(pathToFileURL(join(BACKEND_DIR, 'dist', 'src', p)).href);
    ({ DocumentDigestCron: Cron } = await dist('notifications/document-digest.cron.js'));
    ({ NotificationsService: Notifications } = await dist('notifications/notifications.service.js'));
    ({ EmailService: Email } = await dist('email/email.service.js'));
    await one('SELECT 1'); // verifies the fixture database (marker + guard) before Prisma connects
    const { Pool } = backendRequire('pg');
    const { PrismaPg } = backendRequire('@prisma/adapter-pg');
    const { PrismaClient } = backendRequire('@prisma/client');
    pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 3 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

    const type = ids.DOCTYPE_PASSPORT;
    const emp = (label, tenant, agency, extra = {}, deleted = false) =>
      employee(label, { tenant, agency, firstName: 'Digest', lastName: label.slice(4), deleted, extra });
    P.E_A = await emp('P3G_EA', 'A', 'AG_A1');
    P.E_B = await emp('P3G_EB', 'B', 'AG_B1');
    P.E_C = await emp('P3G_EC', 'C', 'AG_C1');
    P.E_DEL = await emp('P3G_EDEL', 'A', 'AG_A1', {}, true);
    P.E_CONFLICT = await emp('P3G_ECONF', 'A', 'AG_B1'); // stamped tenant A, agency in tenant B
    P.AP_A = await applicant('P3G_APA', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Digest', lastName: 'Applicant' });

    const d = (label, tenant, ownerId, expiryDate, { ownerType = 'EMPLOYEE', status = 'VERIFIED', extra = {} } = {}) =>
      document(label, { tenant, ownerId, ownerType, typeId: type, status, expiryDate, extra });
    const yesterday = new Date('2026-03-27T00:00:00Z');
    P.D_TODAY_UTC = await d('P3G_TODAY_UTC', 'A', P.E_A, new Date('2026-03-28T00:00:00Z'));     // date-only storage
    P.D_TODAY_LOCAL = await d('P3G_TODAY_LOCAL', 'A', P.E_A, new Date('2026-03-27T23:00:00Z')); // local-midnight storage
    P.D_YESTERDAY = await d('P3G_YESTERDAY', 'A', P.E_A, yesterday);
    P.D_SOON_IN = await d('P3G_SOON_IN', 'A', P.E_A, new Date('2026-05-27T00:00:00Z'));          // today + 60
    P.D_SOON_OUT = await d('P3G_SOON_OUT', 'A', P.E_A, new Date('2026-05-28T00:00:00Z'));        // today + 61
    P.D_REJECTED = await d('P3G_REJECTED', 'A', P.E_A, new Date('2027-06-01T00:00:00Z'), { status: 'REJECTED' });
    P.D_ARCHIVED = await d('P3G_ARCHIVED', 'A', P.E_A, yesterday, { extra: { archivedAt: new Date('2026-03-01T00:00:00Z'), archivedBy: ids.U_A_HR } });
    P.D_SOFTDEL = await d('P3G_SOFTDEL', 'A', P.E_A, yesterday, { extra: { deletedAt: new Date('2026-03-01T00:00:00Z'), deletedBy: ids.U_A_HR } });
    P.D_DELOWNER = await d('P3G_DELOWNER', 'A', P.E_DEL, yesterday);
    P.D_CONF_PERSON = await d('P3G_CONF_PERSON', 'A', P.E_CONFLICT, yesterday);
    P.D_CONF_DOC = await d('P3G_CONF_DOC', 'B', P.E_A, yesterday);                  // document stamped B, owner in A
    P.D_APP = await d('P3G_APP', 'A', P.AP_A, yesterday, { ownerType: 'APPLICANT' });
    P.D_B = await d('P3G_B', 'B', P.E_B, yesterday);
    P.D_C = await d('P3G_C', 'C', P.E_C, yesterday);

    // Synthetic recipients: home agency in tenant A, HR Manager, membership state varies.
    const user = async (label, membership) => {
      U[label] = await cloneRow('users', ids.U_A_HR, { id: p2id(label), email: `${label.toLowerCase().replace(/_/g, '.')}@digest.test`, lastName: label });
      await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "updatedAt") VALUES ($1, $2, $3, $4::"MembershipStatus", now(), now()) ON CONFLICT DO NOTHING`,
        [p2id(`${label}_TM`), U[label], ids.T_A, membership]);
      return U[label];
    };
    await user('P3G_R_REMOVED', 'REMOVED');
    await user('P3G_R_SUSPENDED', 'SUSPENDED');
    await user('P3G_R_OPTOUT', 'ACTIVE');
    const off = { email: false, in_app: true, sms: false };
    await q(`INSERT INTO notification_preferences (id, "userId", "updatedAt", preferences) VALUES ($1, $2, now(), $3::jsonb)
             ON CONFLICT ("userId") DO UPDATE SET preferences = EXCLUDED.preferences`,
      [p2id('P3G_PREF'), U.P3G_R_OPTOUT, JSON.stringify({ DOCUMENT_EXPIRING_SOON: off, DOCUMENT_EXPIRED: off, DOCUMENT_REJECTED: off })]);
    return P;
  })();
  return seeded;
}
before(seed);
after(async () => { await prisma?.$disconnect().catch(() => {}); await pool?.end().catch(() => {}); await closeDb(); });

/** One digest run with captured delivery. Returns { result, mails } where
 *  mails[i] = { to, rows, tenantLabel, subject, html } and rows are limited
 *  to this test's synthetic documents. */
async function run(opts) {
  const config = { get: (k, dflt) => (k === 'FRONTEND_URL' ? FRONTEND : k === 'RESEND_API_KEY' ? '' : dflt) };
  const email = new Email(config);
  need(!email.apiKey, 'an e-mail delivery key is configured — refusing to run the digest');
  const transport = [];
  email.sendMail = async (to, subject, html) => { transport.push({ to, subject, html }); };
  const mails = [];
  const realDigest = email.sendDocumentDigestEmail.bind(email);
  email.sendDocumentDigestEmail = async (to, name, rows, tenantLabel, locale) => {
    mails.push({ to, rows, tenantLabel, locale });
    await realDigest(to, name, rows, tenantLabel, locale);
  };
  const notifications = new Notifications(prisma, undefined);
  const scheduler = { deleteCronJob() {}, addCronJob() {} };
  const cron = new Cron(prisma, email, notifications, scheduler);
  const result = await cron.runOnce(opts);
  // Phase 6 (R-4): a recipient's digest may be split into segments of
  // MAX_ITEMS_PER_EMAIL rows; the segments of one recipient are merged here
  // (each transport call is paired with its own digest call, in order).
  const merged = new Map();
  mails.forEach((m, i) => {
    const t = transport[i];
    const prev = merged.get(m.to);
    const rows = m.rows.filter((r) => String(r.documentName).startsWith('P2DOC P3G_'));
    if (!prev) merged.set(m.to, { ...m, rows, subject: t?.subject, html: t?.html ?? '', segments: 1 });
    else { prev.rows.push(...rows); prev.html += t?.html ?? ''; prev.segments += 1; }
  });
  const recipients = [...new Set(transport.map((t) => t.to))].map((to) => ({ to }));
  return { result, mails: [...merged.values()], transport: recipients };
}
const mailTo = (mails, label) => mails.find((m) => m.to === (ids.EMAIL?.[label] ?? `${label.toLowerCase().replace(/_/g, '.')}@digest.test`));
const names = (m) => new Set((m?.rows ?? []).map((r) => r.documentName.replace('P2DOC ', '')));
const rowFor = (m, label) => m?.rows.find((r) => r.documentName === `P2DOC ${label}`);

let baseRun;
const base = async () => (baseRun ??= run({ now: BEFORE_MIDNIGHT }));

secTest('P3-DIGEST-RECIPIENTS-01', { area: 'notifications', sec: ['REV-053'], title: 'tenant documents reach the current authorised members of that tenant only' }, async () => {
  const { mails } = await base();
  const a = mailTo(mails, 'U_A_HR');
  need(a, 'tenant-A HR Manager received no digest');
  violation('CORRECT_RECIPIENT', names(a).has('P3G_YESTERDAY') && names(a).has('P3G_APP'), 'tenant-A HR Manager misses tenant-A documents');
  violation('CORRECT_RECIPIENT', names(mailTo(mails, 'U_A_COMPLIANCE')).has('P3G_YESTERDAY'), 'tenant-A Compliance Officer misses tenant-A documents');
  violation('FOREIGN_EXCLUDED', !names(a).has('P3G_B') && !names(a).has('P3G_C'), 'tenant-A recipient received another tenant\'s documents');
  const b = mailTo(mails, 'U_B_HR');
  violation('FOREIGN_EXCLUDED', names(b).has('P3G_B') && !names(b).has('P3G_YESTERDAY') && !names(b).has('P3G_C'), 'tenant-B recipient scope is wrong');
  for (const label of ['U_A_RECRUITER', 'U_A_READONLY', 'U_NOTENANT_ADMIN']) {
    violation('ROLE_EXCLUDED', names(mailTo(mails, label)).size === 0, `${label} received tenant documents`);
  }
  // Tenant roles, not the home role: HR Manager in A but Read Only in B.
  const diff = names(mailTo(mails, 'U_DIFFROLE'));
  violation('TENANT_ROLE', diff.has('P3G_YESTERDAY') && !diff.has('P3G_B'), 'a role held in another tenant was used');
  // Two tenants with a notify role in each: both, each row labelled with its tenant.
  const multi = mailTo(mails, 'U_MULTI');
  violation('MULTI_TENANT', names(multi).has('P3G_YESTERDAY') && names(multi).has('P3G_B') && !names(multi).has('P3G_C'), 'multi-tenant member scope is wrong');
  violation('MULTI_LABEL', rowFor(multi, 'P3G_B')?.tenantLabel === 'Secfix Tenant B' && rowFor(multi, 'P3G_YESTERDAY')?.tenantLabel === 'Secfix Tenant A', 'multi-tenant rows are not labelled with their tenant');
  violation('SINGLE_LABEL', a.tenantLabel === 'Secfix Tenant A' && rowFor(a, 'P3G_YESTERDAY')?.tenantLabel == null, 'single-tenant digest labelling changed');
  // An active membership in tenant C (HR Manager there) counts even though the home agency is in A.
  const triRev = names(mailTo(mails, 'U_TRI_REV'));
  violation('MEMBERSHIP_TENANT', triRev.has('P3G_C') && triRev.has('P3G_YESTERDAY'), 'documents of a tenant the user is an active member of are missing');
});

secTest('P3-DIGEST-MEMBERSHIP-01', { area: 'notifications', sec: ['REV-053'], title: 'removed and suspended memberships receive nothing from that tenant (home agency alone is not enough)' }, async () => {
  const { mails } = await base();
  violation('REMOVED_EXCLUDED', names(mailTo(mails, 'P3G_R_REMOVED')).size === 0, 'a user whose tenant membership is REMOVED received the tenant digest');
  violation('SUSPENDED_EXCLUDED', names(mailTo(mails, 'P3G_R_SUSPENDED')).size === 0, 'a user whose tenant membership is SUSPENDED received the tenant digest');
  violation('REMOVED_EXCLUDED', !names(mailTo(mails, 'U_TRI_REV')).has('P3G_B'), 'a REMOVED tenant-B membership still receives tenant-B documents');
  violation('SUSPENDED_EXCLUDED', !names(mailTo(mails, 'U_SUSPENDED_B')).has('P3G_B'), 'a SUSPENDED tenant-B membership still receives tenant-B documents');
});

secTest('P3-DIGEST-EXPIRY-01', { area: 'notifications', sec: ['REV-053', 'BD-22'], title: 'expiry follows the Bratislava day: today is not expired before local midnight; the 60-day window is inclusive' }, async () => {
  const a0 = mailTo((await base()).mails, 'U_A_HR');
  for (const l of ['P3G_TODAY_UTC', 'P3G_TODAY_LOCAL']) {
    violation('TODAY_NOT_EXPIRED', rowFor(a0, l)?.reason === 'Expiring soon', `${l} before local midnight: ${rowFor(a0, l)?.reason}`);
    violation('EXPIRY_DATE', rowFor(a0, l)?.expiryDate === '2026-03-28', `${l} shows date ${rowFor(a0, l)?.expiryDate}`);
  }
  violation('YESTERDAY_EXPIRED', rowFor(a0, 'P3G_YESTERDAY')?.reason === 'Expired', 'a document that expired yesterday is not Expired');
  violation('WINDOW', rowFor(a0, 'P3G_SOON_IN')?.reason === 'Expiring soon' && !rowFor(a0, 'P3G_SOON_OUT'), 'the 60-day window differs from the dashboard');
  violation('REJECTED', rowFor(a0, 'P3G_REJECTED')?.reason === 'Rejected', 'rejected document missing');
  const a1 = mailTo((await run({ now: AT_MIDNIGHT })).mails, 'U_A_HR');
  for (const l of ['P3G_TODAY_UTC', 'P3G_TODAY_LOCAL']) {
    violation('EXPIRED_AT_MIDNIGHT', rowFor(a1, l)?.reason === 'Expired', `${l} at local midnight: ${rowFor(a1, l)?.reason}`);
  }
  const a2 = mailTo((await run({ now: AFTER_DST })).mails, 'U_A_HR');
  violation('DST', rowFor(a2, 'P3G_TODAY_UTC')?.reason === 'Expired' && rowFor(a2, 'P3G_SOON_OUT')?.reason === 'Expiring soon', 'the day after the DST change is evaluated wrongly');
});

secTest('P3-DIGEST-EXCLUSIONS-01', { area: 'notifications', sec: ['REV-053', 'BD-23'], title: 'archived, soft-deleted, deleted-owner and conflicting-tenant documents are never sent' }, async () => {
  const { mails } = await base();
  const all = new Set(mails.flatMap((m) => [...names(m)]));
  need(all.has('P3G_YESTERDAY'), 'the control document was not sent at all');
  violation('ARCHIVED_EXCLUDED', !all.has('P3G_ARCHIVED'), 'an archived document was sent');
  violation('SOFTDELETED_EXCLUDED', !all.has('P3G_SOFTDEL'), 'a soft-deleted document was sent');
  violation('DELETED_OWNER_EXCLUDED', !all.has('P3G_DELOWNER'), 'a document of a deleted owner was sent');
  violation('CONFLICT_EXCLUDED', !all.has('P3G_CONF_PERSON'), 'a document whose owner has conflicting tenant metadata was sent');
  violation('CONFLICT_EXCLUDED', !all.has('P3G_CONF_DOC'), 'a document whose tenant stamp conflicts with its owner was sent');
});

secTest('P3-DIGEST-PREFS-01', { area: 'notifications', sec: ['REV-053'], title: 'the per-event e-mail preference is respected' }, async () => {
  const { mails, result } = await base();
  violation('OPT_OUT', !mailTo(mails, 'P3G_R_OPTOUT'), 'a recipient who opted out of all digest events received the digest');
  violation('OPT_OUT_COUNTED', result.skippedNoOptIn >= 1, `skippedNoOptIn=${result.skippedNoOptIn}`);
  // Control: the same user without the opt-out is an authorised recipient.
  await q(`UPDATE notification_preferences SET preferences = '{}'::jsonb WHERE "userId" = $1`, [U.P3G_R_OPTOUT]);
  try {
    const { mails: m2 } = await run({ now: BEFORE_MIDNIGHT, onlyUserId: U.P3G_R_OPTOUT });
    violation('OPT_IN_CONTROL', names(mailTo(m2, 'P3G_R_OPTOUT')).has('P3G_YESTERDAY'), 'the control recipient got nothing (test would pass vacuously)');
  } finally {
    const off = { email: false, in_app: true, sms: false };
    await q(`UPDATE notification_preferences SET preferences = $2::jsonb WHERE "userId" = $1`, [U.P3G_R_OPTOUT, JSON.stringify({ DOCUMENT_EXPIRING_SOON: off, DOCUMENT_EXPIRED: off, DOCUMENT_REJECTED: off })]);
  }
});

secTest('P3-DIGEST-LINKS-01', { area: 'notifications', sec: ['REV-053'], title: 'deep links point at the document and its owner profile, rendered with the frontend origin' }, async () => {
  const a = mailTo((await base()).mails, 'U_A_HR');
  const emp = rowFor(a, 'P3G_YESTERDAY');
  const app = rowFor(a, 'P3G_APP');
  violation('DOC_LINK', emp?.documentPath === `/dashboard/documents/${P.D_YESTERDAY}`, `document path ${emp?.documentPath}`);
  violation('PERSON_LINK', emp?.personPath === `/dashboard/employees/${P.E_A}` && emp?.personType === 'Employee', `employee path ${emp?.personPath}`);
  violation('PERSON_LINK', app?.personPath === `/dashboard/applicants/${P.AP_A}` && app?.personType === 'Applicant', `applicant path ${app?.personPath}`);
  violation('PERSON_NAME', emp?.personName === 'Digest EA' && app?.personName === 'Digest Applicant', `names ${emp?.personName} / ${app?.personName}`);
  violation('RENDERED', a.html.includes(`${FRONTEND}/dashboard/documents/${P.D_YESTERDAY}`) && a.html.includes(`${FRONTEND}/dashboard/applicants/${P.AP_A}`), 'the rendered e-mail does not carry the deep links');
});

// Phase 7A (BD-08, approved 2026-12-05): a document digest carries company
// data, so it needs a current membership of that company plus the permission
// there — platform authority gives NO automatic blanket digest. This replaces
// the Phase 3 expectation (platform recipients saw every tenant), which BD-08
// left pending until now.
secTest('P3-DIGEST-PLATFORM-01', { area: 'notifications', sec: ['REV-053', 'BD-08'], title: 'BD-08: a platform administrator receives company document rows only as a current, permitted member of that company; Send Me is limited to the caller' }, async () => {
  const { mails } = await base();
  for (const label of ['U_PA_NOTENANT', 'U_PA_SUPPORT_NT']) {
    const m = mailTo(mails, label);
    violation('BD08_NO_BLANKET_ACCESS', !m || names(m).size === 0, `${label} (platform authority, no company membership) received company document rows: ${[...names(m)].join(', ')}`);
  }
  // U_PA_OPERATOR is a member of tenant A only: never rows of B or C.
  const op = names(mailTo(mails, 'U_PA_OPERATOR'));
  violation('BD08_MEMBERSHIP_REQUIRED', !op.has('P3G_B') && !op.has('P3G_C'), `platform operator received rows of a company it is not a member of: ${[...op].join(', ')}`);
  const me = await run({ now: BEFORE_MIDNIGHT, onlyUserId: ids.U_B_HR });
  violation('SEND_ME_ONLY_CALLER', me.transport.length === 1 && me.transport[0].to === ids.EMAIL.U_B_HR, `Send Me reached ${me.transport.length} recipient(s)`);
  violation('SEND_ME_SCOPE', names(me.mails[0]).has('P3G_B') && !names(me.mails[0]).has('P3G_YESTERDAY'), 'Send Me widened the caller scope');
  const removed = await run({ now: BEFORE_MIDNIGHT, onlyUserId: U.P3G_R_REMOVED });
  violation('SEND_ME_REMOVED', removed.transport.length === 0, 'Send Me reached a user without a current membership');
  assert.ok(true);
});
