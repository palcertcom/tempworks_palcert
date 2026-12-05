// Phase 6 Package C — TW-019 note reminders (BD-34, approved 2026-12-05).
//
//   One assignee, one Europe/Bratislava date and time, no recurrence; in-app
//   and e-mail according to the assignee's preferences; complete and cancel;
//   the note's privacy is never weakened by a reminder.
//
// HTTP for every user action (creation, authorization, lifecycle, history).
// Delivery in-process against the compiled NotificationsService / outbox
// worker with an INJECTED clock and CAPTURED e-mail (in-memory recorder; the
// run refuses to start when a delivery key is configured). Every delivery
// instant is in 2027, after the fixture server's clock, so the server's own
// one-minute reminder tick never delivers a test reminder. Each delivery test
// owns its own month, in file order, so a scan never reaches a reminder of a
// later test. All data is synthetic (labels P6R_*).
import { after, before } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, listOf, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { p2id, employee, applicant, cloneRow, codeOf } from '../lib/phase2.mjs';
import { backendRequire, BACKEND_DIR, dbUrl, readEnvFile } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

const HR = () => tokenFor('U_A_HR');
const MULTI = () => tokenFor('U_MULTI');          // HR Manager of tenant A, not an author, not an admin
const ADMIN = () => tokenFor('U_A_SYSADMIN');     // System Admin of tenant A
const READONLY = () => tokenFor('U_A_READONLY');
const BHR = () => tokenFor('U_B_HR');

const EVENT = 'NOTE_REMINDER_DUE';
const at = (iso) => new Date(iso);
const MIN = 60_000;
const NOTE_TEXT = 'P6R confidential note body — must never leave the note';

let prisma, pool, Notifications, Worker, Email, policy;
const P = {};
let seeded;

async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    const dist = (p) => import(pathToFileURL(join(BACKEND_DIR, 'dist', 'src', p)).href);
    ({ NotificationsService: Notifications } = await dist('notifications/notifications.service.js'));
    ({ NotificationEmailWorker: Worker } = await dist('notifications/notification-email-worker.service.js'));
    ({ EmailService: Email } = await dist('email/email.service.js'));
    policy = await dist('notifications/delivery-policy.js');
    const { Pool } = backendRequire('pg');
    const { PrismaPg } = backendRequire('@prisma/adapter-pg');
    const { PrismaClient } = backendRequire('@prisma/client');
    pool = new Pool({ connectionString: dbUrl(readEnvFile(), APPROVED_DATABASES.main), max: 6 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    P.E_A = await employee('P6R_EA', { tenant: 'A', agency: 'AG_A1', firstName: 'Remy', lastName: 'Reminderova' });
    P.E_B = await employee('P6R_EB', { tenant: 'B', agency: 'AG_B1', firstName: 'Remy', lastName: 'Betova' });
    return P;
  })();
  return seeded;
}
before(seed);
after(async () => { await prisma?.$disconnect().catch(() => {}); await pool?.end().catch(() => {}); await closeDb(); });

const emailOf = (label) => `${label.toLowerCase().replace(/_/g, '.')}@phase6.test`;
/** A synthetic HR Manager of tenant A with its own NOTE_REMINDER_DUE preference. */
async function recipient(label, { inApp = true, email = true, membership = 'ACTIVE' } = {}) {
  const id = await cloneRow('users', ids.U_A_HR, { id: p2id(label), email: emailOf(label), lastName: label });
  await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "updatedAt") VALUES ($1, $2, $3, $4::"MembershipStatus", now(), now()) ON CONFLICT DO NOTHING`,
    [p2id(`${label}_TM`), id, ids.T_A, membership]);
  await q(`INSERT INTO notification_preferences (id, "userId", "updatedAt", preferences) VALUES ($1, $2, now(), $3::jsonb)
           ON CONFLICT ("userId") DO UPDATE SET preferences = EXCLUDED.preferences`,
    [p2id(`${label}_PREF`), id, JSON.stringify({ [EVENT]: { in_app: inApp, email } })]);
  return id;
}

const note = async (ownerId, { isPrivate = false, token, ownerType = 'EMPLOYEE', text = NOTE_TEXT } = {}) => {
  const r = await api('POST', '/profile-notes', { token: token ?? await HR(), body: { ownerType, ownerId, text, isPrivate } });
  assertOk(r, 'create note');
  return payloadOf(r).id;
};
const create = async (noteId, body, token) => api('POST', `/profile-notes/${noteId}/reminders`, { token: token ?? await HR(), body });
const mk = async (noteId, assigneeId, date, time, token) => {
  const r = await create(noteId, { assigneeId, date, time }, token);
  assertOk(r, `create reminder ${date} ${time}`);
  return payloadOf(r);
};
const row = (id) => one(`SELECT * FROM profile_note_reminders WHERE id = $1`, [id]);
const events = async (id) => (await q(`SELECT action, version, "actorId", details FROM profile_note_reminder_events WHERE "reminderId" = $1 ORDER BY "createdAt", id`, [id]));
const inApp = (id) => q(`SELECT * FROM notifications WHERE params->>'reminderId' = $1 ORDER BY "createdAt"`, [id]);
const outbox = (id) => q(`SELECT * FROM notification_email_outbox WHERE params->>'reminderId' = $1 ORDER BY "createdAt"`, [id]);
const ledger = (id) => q(`SELECT channel, lifecycle FROM notification_subject_ledger WHERE "subjectType" = 'NOTE_REMINDER' AND "subjectId" = $1 ORDER BY channel, lifecycle`, [id]);

function services(now, { patch } = {}) {
  const config = { get: (k, dflt) => (k === 'FRONTEND_URL' ? 'https://app.phase6.example.test' : k === 'RESEND_API_KEY' ? '' : dflt) };
  const email = new Email(config);
  need(!email.apiKey, 'an e-mail delivery key is configured — refusing to run');
  const sent = [];
  email.sendMail = async (to, subject, html) => { sent.push({ to, subject, html }); return true; };
  const notifications = new Notifications(prisma, undefined);
  notifications.clock = policy.fixedClock(now);
  patch?.(notifications);
  const worker = new Worker(prisma, email, { get: () => notifications });
  worker.clock = policy.fixedClock(now);
  return { notifications, worker, sent };
}
const scan = (now, opts) => { const s = services(now, opts); return s.notifications.checkNoteReminders({ now }).then((r) => ({ ...r, s })); };
async function drain(s, now) {
  for (let i = 0; i < 400; i += 1) {
    const r = await s.worker.runOnce({ now });
    if (!(r.sent + r.failed + r.cancelled + r.deferred)) break;
  }
}

// ── creation & authorization ────────────────────────────────────────────────
secTest('P6-REM-CREATE-01', { area: 'notes', sec: ['TW-019', 'BD-34'], title: 'an authorized user creates a reminder (Europe/Bratislava wall time → one instant); history and audit are written; readers see it, a read-only user cannot create' }, async () => {
  await seed();
  const n = await note(P.E_A);
  const R = await recipient('P6R_R_CREATE');
  const r = await mk(n, R, '2027-03-02', '09:00');
  const db = await row(r.id);
  violation('INSTANT', db.remindAt.toISOString() === '2027-03-02T08:00:00.000Z' && db.localDate === '2027-03-02' && db.localTime === '09:00' && db.timeZone === 'Europe/Bratislava',
    'the stored instant is the Bratislava wall time (CET in March)', { remindAt: db.remindAt });
  violation('STATE', db.status === 'SCHEDULED' && db.version === 1 && db.tenantId === ids.T_A && db.assigneeId === R && db.createdById === ids.U_A_HR && db.dispatchedVersion === null,
    'a new reminder is SCHEDULED v1 in the note owner\'s tenant', { db });
  const ev = await events(r.id);
  violation('HISTORY', ev.length === 1 && ev[0].action === 'CREATED' && ev[0].actorId === ids.U_A_HR, 'creation is in the history', { ev });
  const audit = await one(`SELECT * FROM audit_logs WHERE entity = 'ProfileNoteReminder' AND "entityId" = $1 AND action = 'NOTE_REMINDER_CREATED'`, [r.id]);
  violation('AUDIT', !!audit && audit.tenantId === ids.T_A && audit.userId === ids.U_A_HR, 'creation is audited in the owner tenant', { audit });
  violation('NO_TEXT', !JSON.stringify({ ev, audit }).includes('P6R confidential'), 'history / audit never carry the note text');
  // Readers of the note see it (per note and per profile).
  const ro = await READONLY();
  const listN = listOf(await api('GET', `/profile-notes/${n}/reminders`, { token: ro }));
  const listP = listOf(await api('GET', `/profile-notes/reminders?ownerType=EMPLOYEE&ownerId=${P.E_A}`, { token: ro }));
  violation('READERS_SEE', listN.some((x) => x.id === r.id) && listP.some((x) => x.id === r.id), 'a note reader lists the reminder');
  violation('RO_NO_ACTIONS', listN.find((x) => x.id === r.id)?.canManage === false, 'a read-only reader is offered no management action');
  const denied = await create(n, { assigneeId: R, date: '2027-03-03', time: '09:00' }, ro);
  violation('RO_CANNOT_CREATE', denied.status === 403 && codeOf(denied) === 'NOTE.ACTION_NOT_PERMITTED', `read-only creation refused, got ${denied.status} ${codeOf(denied)}`);
});

secTest('P6-REM-ASSIGNEE-01', { area: 'notes', sec: ['TW-019', 'BD-34'], title: 'missing, unknown, inactive, foreign-tenant and permissionless assignees are refused; nothing is written' }, async () => {
  await seed();
  const n = await note(P.E_A);
  const inactive = await recipient('P6R_R_INACTIVE');
  await q(`UPDATE users SET status = 'INACTIVE' WHERE id = $1`, [inactive]);
  const removed = await recipient('P6R_R_REMOVED', { membership: 'REMOVED' });
  // A tenant-A member without a tenant-A role (home agency in tenant B): no `employees:read` in A.
  const noRole = await cloneRow('users', ids.U_B_HR, { id: p2id('P6R_R_NOROLE'), email: emailOf('P6R_R_NOROLE'), lastName: 'P6R_R_NOROLE' });
  await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "updatedAt") VALUES ($1, $2, $3, 'ACTIVE'::"MembershipStatus", now(), now()) ON CONFLICT DO NOTHING`,
    [p2id('P6R_R_NOROLE_TM'), noRole, ids.T_A]);
  const before = await one(`SELECT count(*)::int AS n FROM profile_note_reminders WHERE "noteId" = $1`, [n]);
  const cases = [
    ['missing', {}, 400, null],
    ['unknown', { assigneeId: p2id('P6R_NOBODY') }, 400, 'NOTE_REMINDER.ASSIGNEE_INVALID'],
    ['inactive', { assigneeId: inactive }, 400, 'NOTE_REMINDER.ASSIGNEE_INVALID'],
    ['other tenant', { assigneeId: ids.U_B_HR }, 400, 'NOTE_REMINDER.ASSIGNEE_NOT_AUTHORIZED'],
    ['removed membership', { assigneeId: removed }, 400, 'NOTE_REMINDER.ASSIGNEE_NOT_AUTHORIZED'],
    ['member without a tenant role', { assigneeId: noRole }, 400, 'NOTE_REMINDER.ASSIGNEE_NOT_AUTHORIZED'],
  ];
  for (const [label, extra, status, code] of cases) {
    const r = await create(n, { date: '2027-03-04', time: '10:00', ...extra });
    violation('ASSIGNEE_REFUSED', r.status === status && (!code || codeOf(r) === code), `${label}: expected ${status} ${code ?? ''}, got ${r.status} ${codeOf(r)}`);
  }
  const after = await one(`SELECT count(*)::int AS n FROM profile_note_reminders WHERE "noteId" = $1`, [n]);
  violation('NOTHING_WRITTEN', after.n === before.n, 'no reminder row for a refused assignee');
  const opts = listOf(await api('GET', `/profile-notes/${n}/reminder-assignees`, { token: await HR() }));
  violation('PICKER', opts.some((u) => u.id === ids.U_A_HR) && !opts.some((u) => [ids.U_B_HR, inactive, removed, noRole].includes(u.id)),
    'the assignee picker offers active members with access only');
  violation('PICKER_MINIMAL', opts.every((u) => Object.keys(u).sort().join() === 'firstName,id,lastName'), 'the picker exposes names only', { sample: opts[0] });
});

secTest('P6-REM-FOREIGN-01', { area: 'notes', sec: ['TW-019', 'BD-34', 'BD-05'], title: 'a foreign tenant can neither create, list, read history of, nor change reminders of another tenant\'s note' }, async () => {
  await seed();
  const nB = await note(P.E_B, { token: await BHR() });
  const rB = await mk(nB, ids.U_B_HR, '2027-03-05', '09:00', await BHR());
  const nA = await note(P.E_A);
  const hr = await HR();
  const b = await BHR();
  const c1 = await create(nA, { assigneeId: ids.U_B_HR, date: '2027-03-05', time: '09:00' }, b);
  violation('FOREIGN_CREATE', c1.status === 404, `B cannot create on A's note, got ${c1.status}`);
  const probes = [
    ['GET', `/profile-notes/${nB}/reminders`], ['GET', `/profile-notes/reminders/${rB.id}/history`],
    ['PATCH', `/profile-notes/reminders/${rB.id}`, { time: '11:00', date: '2027-03-06' }],
    ['POST', `/profile-notes/reminders/${rB.id}/complete`, {}], ['POST', `/profile-notes/reminders/${rB.id}/cancel`, {}],
    ['GET', `/profile-notes/${nB}/reminder-assignees`],
  ];
  for (const [m, path, body] of probes) {
    const r = await api(m, path, { token: hr, body });
    violation('FOREIGN_HIDDEN', r.status === 404, `${m} ${path}: A must get 404, got ${r.status}`);
  }
  const listed = listOf(await api('GET', `/profile-notes/reminders?ownerType=EMPLOYEE&ownerId=${P.E_B}`, { token: hr }));
  violation('FOREIGN_LIST', !listed.some((x) => x.id === rB.id), 'no foreign reminder in a listing');
  const still = await row(rB.id);
  violation('UNCHANGED', still.status === 'SCHEDULED' && still.version === 1, 'the foreign reminder is unchanged');
});

secTest('P6-REM-PRIVATE-01', { area: 'notes', sec: ['TW-019', 'BD-34', 'BD-30'], title: 'a private note: only users who may read it can be assigned; others neither see its reminders nor appear in the picker' }, async () => {
  await seed();
  const n = await note(P.E_A, { isPrivate: true });
  const r1 = await create(n, { assigneeId: ids.U_MULTI, date: '2027-03-06', time: '09:00' });
  violation('PRIVATE_ASSIGNEE_REFUSED', r1.status === 400 && codeOf(r1) === 'NOTE_REMINDER.ASSIGNEE_NOT_AUTHORIZED', `an HR user who cannot read the private note is refused, got ${r1.status} ${codeOf(r1)}`);
  const ok = await mk(n, ids.U_A_SYSADMIN, '2027-03-06', '09:00');
  const own = await mk(n, ids.U_A_HR, '2027-03-06', '09:30');
  const picker = listOf(await api('GET', `/profile-notes/${n}/reminder-assignees`, { token: await HR() })).map((u) => u.id);
  violation('PICKER_PRIVATE', picker.includes(ids.U_A_HR) && picker.includes(ids.U_A_SYSADMIN) && !picker.includes(ids.U_MULTI), 'the picker offers the author and owning-tenant admins only', { picker });
  const m = await MULTI();
  const viaNote = await api('GET', `/profile-notes/${n}/reminders`, { token: m });
  const viaOwner = listOf(await api('GET', `/profile-notes/reminders?ownerType=EMPLOYEE&ownerId=${P.E_A}`, { token: m }));
  const hist = await api('GET', `/profile-notes/reminders/${ok.id}/history`, { token: m });
  const done = await api('POST', `/profile-notes/reminders/${own.id}/complete`, { token: m, body: {} });
  violation('PRIVATE_HIDDEN', viaNote.status === 404 && !viaOwner.some((x) => [ok.id, own.id].includes(x.id)) && hist.status === 404 && done.status === 404,
    'a user who cannot read the note cannot see or act on its reminders', { viaNote: viaNote.status, hist: hist.status, done: done.status });
});

secTest('P6-REM-TIME-01', { area: 'notes', sec: ['TW-019', 'BD-34'], title: 'Europe/Bratislava: valid times stored exactly; invalid, nonexistent (spring) and ambiguous (autumn) times are refused or explicitly disambiguated; past and too-far times are refused' }, async () => {
  await seed();
  const n = await note(P.E_A);
  const R = await recipient('P6R_R_TIME');
  const summer = await mk(n, R, '2027-07-01', '09:00');
  violation('CEST', (await row(summer.id)).remindAt.toISOString() === '2027-07-01T07:00:00.000Z', 'summer time is UTC+2');
  const bad = async (body, code, label) => {
    const r = await create(n, { assigneeId: R, ...body });
    violation('TIME_REFUSED', r.status === 400 && (code === null || codeOf(r) === code), `${label}: expected 400 ${code ?? ''}, got ${r.status} ${codeOf(r)}`);
    return r;
  };
  await bad({ date: '2027-02-30', time: '09:00' }, 'NOTE_REMINDER.TIME_INVALID', '30 February');
  await bad({ date: '2027-03-01', time: '24:00' }, 'NOTE_REMINDER.TIME_INVALID', '24:00');
  await bad({ date: '2027-03-01', time: '9:00' }, null, 'malformed time');
  await bad({ date: '2027-03-28', time: '02:30' }, 'NOTE_REMINDER.TIME_NONEXISTENT', 'spring-forward gap');
  const amb = await bad({ date: '2027-10-31', time: '02:30' }, 'NOTE_REMINDER.TIME_AMBIGUOUS', 'autumn overlap');
  violation('AMBIGUOUS_OPTIONS', amb.body?.params?.earlier === '2027-10-31T00:30:00.000Z' && amb.body?.params?.later === '2027-10-31T01:30:00.000Z',
    'the ambiguous answer names both instants', { params: amb.body?.params });
  const early = await mk(n, R, '2027-10-31', '02:30').catch(() => null);
  violation('NO_SILENT_PICK', early === null, 'an ambiguous time is never picked silently');
  const e = payloadOf(await create(n, { assigneeId: R, date: '2027-10-31', time: '02:30', disambiguation: 'EARLIER' }));
  const l = payloadOf(await create(n, { assigneeId: R, date: '2027-10-31', time: '02:30', disambiguation: 'LATER' }));
  violation('DISAMBIGUATED', (await row(e.id)).remindAt.toISOString() === '2027-10-31T00:30:00.000Z' && (await row(l.id)).remindAt.toISOString() === '2027-10-31T01:30:00.000Z',
    'EARLIER / LATER select the two instants');
  await bad({ date: '2020-01-01', time: '09:00' }, 'NOTE_REMINDER.TIME_IN_PAST', 'past');
  await bad({ date: '2035-01-01', time: '09:00' }, 'NOTE_REMINDER.TIME_TOO_FAR', 'too far');
  // Cleanup: these are scheduling checks only — cancel so no later scan delivers them.
  for (const x of [summer, e, l]) assertOk(await api('POST', `/profile-notes/reminders/${x.id}/cancel`, { token: await HR(), body: {} }), 'cancel');
});

// ── delivery ────────────────────────────────────────────────────────────────
const T_DUE = at('2027-04-06T07:00:00Z'); // Tue 09:00 CEST
secTest('P6-REM-DUE-01', { area: 'notifications', sec: ['TW-019', 'BD-34', 'P6-NOTIFICATION-SCHEMA'], title: 'nothing before the due time; at the due time ONE in-app notification and ONE e-mail, generic (no note text, no name), linked to the profile; repeated and concurrent scans add nothing' }, async () => {
  await seed();
  const n = await note(P.E_A);
  const R = await recipient('P6R_R_DUE');
  const r = await mk(n, R, '2027-04-06', '09:00');
  const early = await scan(new Date(T_DUE.getTime() - MIN));
  violation('NOT_BEFORE_DUE', (await inApp(r.id)).length === 0 && (await outbox(r.id)).length === 0 && (await ledger(r.id)).length === 0 && (await row(r.id)).dispatchedVersion === null,
    'nothing is claimed or sent a minute before the due time', { early: { ...early, s: undefined } });
  // Two workers at the due time, concurrently.
  await Promise.all([scan(T_DUE), scan(T_DUE)]);
  const ia = await inApp(r.id);
  const ob = await outbox(r.id);
  violation('ONCE', ia.length === 1 && ob.length === 1, `exactly one in-app and one e-mail, got ${ia.length} / ${ob.length}`);
  violation('RECIPIENT', ia[0].userId === R && ob[0].userId === R && ia[0].tenantId === ids.T_A && ob[0].tenantId === ids.T_A, 'to the assignee, in the reminder tenant');
  violation('LINK', ia[0].relatedEntity === 'EMPLOYEE' && ia[0].relatedEntityId === P.E_A && ob[0].relatedEntity === 'EMPLOYEE', 'the notification links to the profile');
  violation('EVENT', ia[0].eventType === EVENT && ob[0].eventType === EVENT && ob[0].eventClass === 'SCHEDULED', 'NOTE_REMINDER_DUE, class SCHEDULED');
  const blob = JSON.stringify({ ia, ob });
  violation('NO_LEAK', !blob.includes('P6R confidential') && !blob.includes('Reminderova') && !blob.includes(n), 'no note text, person name or note id in the notification / outbox', {});
  const db = await row(r.id);
  violation('SETTLED', db.dispatchedVersion === 1 && db.deliveredAt && !db.suppressedAt, 'the version is recorded as delivered once');
  const ev = (await events(r.id)).filter((x) => x.action === 'DISPATCHED');
  violation('ONE_DISPATCH_EVENT', ev.length === 1 && ev[0].details?.claimed?.in_app === true && ev[0].details?.claimed?.email === true, 'one DISPATCHED history entry', { ev });
  await scan(new Date(T_DUE.getTime() + 10 * MIN));
  violation('IDEMPOTENT', (await inApp(r.id)).length === 1 && (await outbox(r.id)).length === 1, 'a later scan adds nothing');
  const s = services(T_DUE);
  await drain(s, T_DUE);
  const mail = s.sent.filter((m) => m.to === emailOf('P6R_R_DUE'));
  violation('MAIL_SENT', mail.length === 1 && !mail[0].html.includes('P6R confidential') && !mail[0].html.includes('Reminderova'), 'one e-mail, without the note text or the name', { n: mail.length });
});

const T_PREF = at('2027-05-04T07:00:00Z'); // Tue
secTest('P6-REM-PREFS-01', { area: 'notifications', sec: ['TW-019', 'BD-34', 'BD-48'], title: 'in-app / e-mail per the assignee\'s NOTE_REMINDER_DUE preference: both, in-app only, e-mail only, none' }, async () => {
  await seed();
  const n = await note(P.E_A);
  const combos = { BOTH: [true, true], INAPP: [true, false], MAIL: [false, true], NONE: [false, false] };
  const rem = {};
  for (const [k, [inA, em]] of Object.entries(combos)) {
    const u = await recipient(`P6R_R_PREF_${k}`, { inApp: inA, email: em });
    rem[k] = (await mk(n, u, '2027-05-04', '09:00')).id;
  }
  await scan(T_PREF);
  for (const [k, [inA, em]] of Object.entries(combos)) {
    const ia = (await inApp(rem[k])).length;
    const ob = (await outbox(rem[k])).length;
    violation('PREFERENCE', ia === (inA ? 1 : 0) && ob === (em ? 1 : 0), `${k}: expected in-app ${inA} e-mail ${em}, got ${ia} / ${ob}`);
    const db = await row(rem[k]);
    violation('SETTLED_EVEN_IF_OFF', db.dispatchedVersion === 1, `${k}: a preference that says no still settles the version`);
  }
});

const T_SAT = at('2027-06-05T08:00:00Z'); // Sat 10:00 CEST
secTest('P6-REM-WEEKEND-01', { area: 'notifications', sec: ['TW-019', 'BD-36'], title: 'a reminder due on a Saturday: in-app at once, the e-mail deferred to Monday 08:00 Bratislava' }, async () => {
  await seed();
  const n = await note(P.E_A);
  const R = await recipient('P6R_R_WKND');
  const r = await mk(n, R, '2027-06-05', '10:00');
  await scan(T_SAT);
  const ob = await outbox(r.id);
  const monday = policy.weekendDeferralUntil(T_SAT);
  violation('IN_APP_NOW', (await inApp(r.id)).length === 1, 'the in-app notification is immediate');
  violation('DEFERRED', ob.length === 1 && ob[0].deferredReason === 'WEEKEND' && new Date(ob[0].notBefore).getTime() === monday.getTime() && monday.toISOString() === '2027-06-07T06:00:00.000Z',
    'the e-mail waits for Monday 08:00 Europe/Bratislava', { notBefore: ob[0]?.notBefore });
  const sat = services(T_SAT);
  await drain(sat, T_SAT);
  violation('NOT_ON_SATURDAY', !sat.sent.some((m) => m.to === emailOf('P6R_R_WKND')), 'nothing is mailed on Saturday');
  const mon = services(monday);
  await drain(mon, monday);
  violation('MONDAY', mon.sent.filter((m) => m.to === emailOf('P6R_R_WKND')).length === 1, 'mailed on Monday');
});

const T_LIFE = at('2027-07-06T07:00:00Z'); // Tue 09:00 CEST
secTest('P6-REM-LIFECYCLE-01', { area: 'notes', sec: ['TW-019', 'BD-34'], title: 'complete / cancel stop delivery; reschedule delivers once per version, never the stale schedule; a queued e-mail of an old version is cancelled; who may do what' }, async () => {
  await seed();
  const n = await note(P.E_A);
  const R = await recipient('P6R_R_LIFE');
  const hr = await HR();
  const done = await mk(n, R, '2027-07-06', '09:00');
  const gone = await mk(n, R, '2027-07-06', '09:00');
  const moved = await mk(n, R, '2027-07-06', '09:00');
  const roR = await mk(n, ids.U_A_READONLY, '2027-07-06', '09:00');
  // Who may act.
  const m = await MULTI();
  const c1 = await api('POST', `/profile-notes/reminders/${done.id}/complete`, { token: m, body: {} });
  violation('COMPLETE_FORBIDDEN', c1.status === 403 && codeOf(c1) === 'NOTE_REMINDER.NOT_PERMITTED', `neither assignee, creator nor admin: 403, got ${c1.status} ${codeOf(c1)}`);
  const ro = await READONLY();
  const c2 = await api('POST', `/profile-notes/reminders/${roR.id}/complete`, { token: ro, body: {} });
  violation('ASSIGNEE_COMPLETES', c2.status === 201 || c2.status === 200, `a read-only assignee may complete its own reminder, got ${c2.status}`);
  const c3 = await api('POST', `/profile-notes/reminders/${roR.id}/cancel`, { token: ro, body: {} });
  violation('ASSIGNEE_NO_CANCEL', c3.status === 409 || c3.status === 403, `a completed reminder / non-creator cannot cancel, got ${c3.status}`);
  const stale = await api('PATCH', `/profile-notes/reminders/${moved.id}`, { token: hr, body: { date: '2027-07-06', time: '10:00', version: 7 } });
  violation('STALE_VERSION', stale.status === 409 && codeOf(stale) === 'NOTE_REMINDER.CHANGED', `a stale version is refused, got ${stale.status} ${codeOf(stale)}`);
  assertOk(await api('POST', `/profile-notes/reminders/${done.id}/complete`, { token: hr, body: { version: 1 } }), 'creator completes');
  assertOk(await api('POST', `/profile-notes/reminders/${gone.id}/cancel`, { token: hr, body: { reason: 'synthetic: no longer needed' } }), 'creator cancels');
  const again = await api('POST', `/profile-notes/reminders/${done.id}/complete`, { token: hr, body: {} });
  violation('ALREADY_CLOSED', again.status === 409 && codeOf(again) === 'NOTE_REMINDER.ALREADY_CLOSED', `a second completion is refused, got ${again.status} ${codeOf(again)}`);
  assertOk(await api('PATCH', `/profile-notes/reminders/${moved.id}`, { token: hr, body: { date: '2027-07-06', time: '11:00', version: 1 } }), 'reschedule');
  await scan(T_LIFE);
  violation('CLOSED_NOT_SENT', (await inApp(done.id)).length + (await outbox(done.id)).length + (await inApp(gone.id)).length + (await outbox(gone.id)).length === 0,
    'completed and cancelled reminders are never delivered');
  violation('OLD_SCHEDULE_NOT_SENT', (await inApp(moved.id)).length === 0, 'the old time of a rescheduled reminder delivers nothing');
  const T2 = new Date(T_LIFE.getTime() + 2 * 3600_000);
  await scan(T2);
  const ia = await inApp(moved.id);
  violation('NEW_SCHEDULE_SENT', ia.length === 1 && ia[0].params?.lifecycle === 'v2', 'the new schedule delivers once, as version 2', { n: ia.length });
  // A queued e-mail of a delivered version is not sent once the reminder changes.
  const q1 = await mk(n, R, '2027-07-06', '12:00');
  await scan(new Date(T_LIFE.getTime() + 3 * 3600_000));
  violation('QUEUED', (await outbox(q1.id)).length === 1 && (await outbox(q1.id))[0].status === 'PENDING', 'the e-mail is queued');
  assertOk(await api('POST', `/profile-notes/reminders/${q1.id}/complete`, { token: hr, body: {} }), 'complete after delivery');
  const s = services(new Date(T_LIFE.getTime() + 3 * 3600_000));
  await drain(s, new Date(T_LIFE.getTime() + 3 * 3600_000));
  const o = (await outbox(q1.id))[0];
  violation('STALE_EMAIL_CANCELLED', o.status === 'CANCELLED' && /SUBJECT_INELIGIBLE/.test(o.lastError ?? ''),
    'the queued e-mail of a completed reminder is cancelled before delivery', { status: o.status, lastError: o.lastError });
  const hist = listOf(await api('GET', `/profile-notes/reminders/${moved.id}/history`, { token: hr })).map((e) => `${e.action}:${e.version}`);
  violation('HISTORY', JSON.stringify(hist) === JSON.stringify(['CREATED:1', 'RESCHEDULED:2', 'DISPATCHED:2']), 'the history shows every step', { hist });
  const del = await api('DELETE', `/profile-notes/reminders/${moved.id}`, { token: hr });
  violation('NO_PHYSICAL_DELETE', del.status === 404 && !!(await row(moved.id)), 'there is no delete endpoint; the row stays', { status: del.status });
});

const T_RETRY = at('2027-08-03T07:00:00Z'); // Tue
secTest('P6-REM-RETRY-01', { area: 'notifications', sec: ['TW-019', 'R-4'], title: 'an unreadable preference claims nothing and the reminder stays due; a crash inside the claim rolls it back; a restarted worker completes the delivery exactly once; an unreadable preference at delivery retries the e-mail instead of cancelling it' }, async () => {
  await seed();
  const n = await note(P.E_A);
  const R = await recipient('P6R_R_RETRY');
  const r = await mk(n, R, '2027-08-03', '09:00');
  await scan(T_RETRY, { patch: (ns) => { const orig = ns.channelDecision.bind(ns); ns.channelDecision = (u, e, ch) => (ch === 'email' ? Promise.resolve('UNKNOWN') : orig(u, e, ch)); } });
  violation('PARTIAL', (await inApp(r.id)).length === 1 && (await outbox(r.id)).length === 0 && (await row(r.id)).dispatchedVersion === null,
    'in-app delivered, e-mail not claimed, the reminder stays due');
  await scan(T_RETRY, { patch: (ns) => { ns.insertOutboxInTx = async () => { throw new Error('synthetic crash inside the claim'); }; } });
  violation('ROLLED_BACK', (await outbox(r.id)).length === 0 && !(await ledger(r.id)).some((l) => l.channel === 'EMAIL') && (await row(r.id)).dispatchedVersion === null,
    'a crash inside the claiming transaction leaves no claim behind');
  await scan(new Date(T_RETRY.getTime() + 5 * MIN)); // "restart": a fresh service instance
  violation('RECOVERED', (await inApp(r.id)).length === 1 && (await outbox(r.id)).length === 1 && (await row(r.id)).dispatchedVersion === 1,
    'the restarted scan sends the e-mail once and does not repeat the in-app notification');
  const disp = (await events(r.id)).filter((e) => e.action === 'DISPATCHED');
  violation('ONE_DISPATCH', disp.length === 1, 'one DISPATCHED entry');
  // The in-app channel was claimed by the EARLIER scan; the settling scan
  // claimed only the e-mail. The history records the version's delivery
  // per channel (ledger), not the settling worker's share of it.
  violation('HISTORY_RECORDS_DELIVERY', disp[0]?.details?.claimed?.in_app === true && disp[0]?.details?.claimed?.email === true,
    'the DISPATCHED entry records both channels as delivered', { claimed: disp[0]?.details?.claimed });
  // REV-066 at delivery: an unreadable preference neither sends nor cancels
  // the queued e-mail; it is delivered once the preference is readable.
  const T3 = new Date(T_RETRY.getTime() + 6 * MIN);
  const s3 = services(T3, { patch: (ns) => { const orig = ns.channelDecision.bind(ns); ns.channelDecision = (u, e, ch) => (ch === 'email' ? Promise.resolve('UNKNOWN') : orig(u, e, ch)); } });
  await s3.worker.runOnce({ now: T3 }); // one worker pass while the preference is unreadable
  const kept = (await outbox(r.id))[0];
  violation('DELIVERY_RETRIED_NOT_CANCELLED', kept.status === 'PENDING' && /revalidation failed/.test(kept.lastError ?? '') && !s3.sent.some((m) => m.to === emailOf('P6R_R_RETRY')),
    'an unreadable preference at delivery keeps the e-mail pending for a retry (not cancelled, not sent)', { status: kept.status, attempts: kept.attemptCount, lastError: kept.lastError });
  const T4 = new Date(T_RETRY.getTime() + 60 * MIN);
  const s4 = services(T4);
  await drain(s4, T4);
  violation('DELIVERED_WHEN_READABLE', (await outbox(r.id))[0].status === 'SENT' && s4.sent.filter((m) => m.to === emailOf('P6R_R_RETRY')).length === 1,
    'delivered once when the preference is readable again', { status: (await outbox(r.id))[0].status });
});

const T_SUPP = at('2027-09-07T07:00:00Z'); // Tue
secTest('P6-REM-SUPPRESS-01', { area: 'notifications', sec: ['TW-019', 'BD-34', 'BD-30'], title: 'revoked membership, deactivated assignee, deleted note and a note made private are suppressed with their reason; never reassigned; a queued e-mail of a revoked assignee is not sent' }, async () => {
  await seed();
  const hr = await HR();
  const nPub = await note(P.E_A);
  const nDel = await note(P.E_A);
  const nPriv = await note(P.E_A);
  const Rrev = await recipient('P6R_R_REVOKED');
  const Rina = await recipient('P6R_R_DEACT');
  const Rdel = await recipient('P6R_R_NOTEDEL');
  const Rprv = await recipient('P6R_R_PRIV');
  const rRev = await mk(nPub, Rrev, '2027-09-07', '09:00');
  const rIna = await mk(nPub, Rina, '2027-09-07', '09:00');
  const rDel = await mk(nDel, Rdel, '2027-09-07', '09:00');
  const rPrv = await mk(nPriv, Rprv, '2027-09-07', '09:00');
  await q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE "userId" = $1`, [Rrev]);
  await q(`UPDATE users SET status = 'INACTIVE' WHERE id = $1`, [Rina]);
  assertOk(await api('DELETE', `/profile-notes/${nDel}`, { token: hr }), 'soft-delete the note');
  assertOk(await api('PATCH', `/profile-notes/${nPriv}`, { token: hr, body: { isPrivate: true } }), 'make the note private');
  await scan(T_SUPP);
  for (const [r, reason, assignee] of [[rRev, 'ASSIGNEE_NOT_AUTHORIZED', Rrev], [rIna, 'ASSIGNEE_INACTIVE', Rina], [rDel, 'NOTE_DELETED', Rdel], [rPrv, 'ASSIGNEE_NO_NOTE_ACCESS', Rprv]]) {
    const db = await row(r.id);
    violation('SUPPRESSED', db.suppressedReason === reason && db.dispatchedVersion === 1 && !db.deliveredAt && db.status === 'SCHEDULED',
      `${reason}: suppressed with its reason`, { got: db.suppressedReason });
    violation('NOT_DELIVERED', (await inApp(r.id)).length === 0 && (await outbox(r.id)).length === 0, `${reason}: nothing delivered`);
    violation('NOT_REASSIGNED', db.assigneeId === assignee, `${reason}: the assignee is unchanged`);
    violation('HISTORY', (await events(r.id)).some((e) => e.action === 'SUPPRESSED' && e.details?.reason === reason), `${reason}: in the history`);
  }
  const delList = await api('GET', `/profile-notes/${nDel}/reminders`, { token: hr });
  violation('DELETED_NOTE_HIDDEN', delList.status === 404 && !!(await row(rDel.id)), 'a deleted note\'s reminders are not listed, but kept');
  // Delivered, then revoked before the e-mail goes out.
  const Rlate = await recipient('P6R_R_LATE');
  const rLate = await mk(nPub, Rlate, '2027-09-07', '10:00');
  const T2 = new Date(T_SUPP.getTime() + 3600_000);
  await scan(T2);
  violation('QUEUED', (await outbox(rLate.id)).length === 1, 'queued');
  await q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE "userId" = $1`, [Rlate]);
  const s = services(T2);
  await drain(s, T2);
  const o = (await outbox(rLate.id))[0];
  violation('REVOKED_NOT_MAILED', o.status === 'CANCELLED' && !s.sent.some((m) => m.to === emailOf('P6R_R_LATE')), 'a revoked assignee\'s queued e-mail is cancelled', { status: o.status, lastError: o.lastError });
});

const T_CONV = at('2027-10-05T07:00:00Z'); // Tue 09:00 CEST
secTest('P6-REM-CONVERSION-01', { area: 'notes', sec: ['TW-019', 'BD-33', 'REV-054'], title: 'applicant → candidate → employee: the reminder keeps its note, history and assignee, is listed on the employee profile and is delivered with the employee link' }, async () => {
  await seed();
  const cand = await applicant('P6R_CAND', { tenant: 'A', agency: 'AG_A1', tier: 'LEAD', firstName: 'Konrad', lastName: 'Pripomienka',
    extra: { nationality: 'Testland', dateOfBirth: new Date('1988-04-05T00:00:00Z'),
      applicationData: JSON.stringify({ homeAddress: { line1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' }, emergencyFirstName: 'Ada', emergencyLastName: 'Synthetic', emergencyPhone: '+421 900 000 099' }) } });
  const n = await note(cand, { ownerType: 'APPLICANT' });
  const R = await recipient('P6R_R_CONV');
  const r = await mk(n, R, '2027-10-05', '09:00');
  await q(`UPDATE applicants SET tier = 'CANDIDATE' WHERE id = $1`, [cand]);
  const asCand = listOf(await api('GET', `/profile-notes/reminders?ownerType=CANDIDATE&ownerId=${cand}`, { token: await HR() }));
  violation('CANDIDATE_VIEW', asCand.some((x) => x.id === r.id), 'visible on the candidate profile');
  const conv = await api('POST', `/applicants/${cand}/convert`, { token: await HR(), body: { addressLine1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' } });
  assertOk(conv, 'convert');
  const emp = await one(`SELECT "convertedToEmployeeId" AS id FROM applicants WHERE id = $1`, [cand]);
  need(emp?.id, 'the conversion produced an employee');
  const moved = await one(`SELECT "ownerType", "ownerId" FROM profile_notes WHERE id = $1`, [n]);
  violation('NOTE_MOVED', moved.ownerType === 'EMPLOYEE' && moved.ownerId === emp.id, 'the note now belongs to the employee', { moved });
  const db = await row(r.id);
  violation('REMINDER_KEPT', db.noteId === n && db.status === 'SCHEDULED' && db.version === 1 && db.assigneeId === R && db.tenantId === ids.T_A, 'the reminder is unchanged');
  const asEmp = listOf(await api('GET', `/profile-notes/reminders?ownerType=EMPLOYEE&ownerId=${emp.id}`, { token: await HR() }));
  violation('EMPLOYEE_VIEW', asEmp.some((x) => x.id === r.id), 'listed on the employee profile');
  await scan(T_CONV);
  const ia = await inApp(r.id);
  violation('DELIVERED_TO_EMPLOYEE', ia.length === 1 && ia[0].relatedEntity === 'EMPLOYEE' && ia[0].relatedEntityId === emp.id, 'delivered with the employee link', { ia: ia.map((x) => [x.relatedEntity, x.relatedEntityId]) });
  violation('HISTORY_KEPT', (await events(r.id)).map((e) => e.action).join() === 'CREATED,DISPATCHED', 'the history is continuous');
});

secTest('P6-REM-AUDIT-01', { area: 'notes', sec: ['TW-019', 'BD-34', 'SEC-30'], title: 'reschedule, reassign, complete and cancel are audited and in the history with their actor; an admin of the owning tenant may manage a reminder it did not create' }, async () => {
  await seed();
  const n = await note(P.E_A);
  const R1 = await recipient('P6R_R_AUD1');
  const R2 = await recipient('P6R_R_AUD2');
  const hr = await HR();
  const a = await mk(n, R1, '2027-11-02', '09:00');
  assertOk(await api('PATCH', `/profile-notes/reminders/${a.id}`, { token: hr, body: { date: '2027-11-03', time: '10:15', assigneeId: R2 } }), 'reschedule + reassign');
  const m = await MULTI();
  const notCreator = await api('PATCH', `/profile-notes/reminders/${a.id}`, { token: m, body: { assigneeId: R1 } });
  violation('NOT_CREATOR', notCreator.status === 403 && codeOf(notCreator) === 'NOTE_REMINDER.NOT_PERMITTED', `a non-creator HR user cannot reassign, got ${notCreator.status}`);
  assertOk(await api('POST', `/profile-notes/reminders/${a.id}/cancel`, { token: await ADMIN(), body: { reason: 'synthetic admin cancel' } }), 'owning-tenant admin cancels');
  const ev = await events(a.id);
  const seq = ev.map((e) => `${e.action}:${e.version}`).join();
  violation('HISTORY', seq === 'CREATED:1,RESCHEDULED:2,REASSIGNED:2,CANCELLED:2', 'every change is in the history', { seq });
  violation('ACTORS', ev[3].actorId === ids.U_A_SYSADMIN && ev[1].actorId === ids.U_A_HR, 'with its actor');
  const audit = (await q(`SELECT action FROM audit_logs WHERE entity = 'ProfileNoteReminder' AND "entityId" = $1 ORDER BY "createdAt"`, [a.id])).map((x) => x.action).join();
  violation('AUDIT', audit === 'NOTE_REMINDER_CREATED,NOTE_REMINDER_RESCHEDULED,NOTE_REMINDER_REASSIGNED,NOTE_REMINDER_CANCELLED', 'every change is audited', { audit });
  const db = await row(a.id);
  violation('STATE', db.status === 'CANCELLED' && db.cancelledById === ids.U_A_SYSADMIN && db.cancelReason === 'synthetic admin cancel' && db.assigneeId === R2 && db.localTime === '10:15',
    'the final state is attributed');
  const chk = await api('POST', `/profile-notes/reminders/${a.id}/cancel`, { token: hr, body: { reason: 'x'.repeat(501) } });
  violation('REASON_BOUNDED', chk.status === 400, `an over-long reason is refused, got ${chk.status}`);
});
