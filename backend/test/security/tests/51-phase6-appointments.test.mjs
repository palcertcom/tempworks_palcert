// Phase 6 Package D — TW-020 appointments (BD-35, approved 2026-12-05).
//
//   Appointments of candidates / applicants and employees: type, date, time,
//   location, notes, responsible user, status; a list with reminders. No
//   external calendar; Visa.appointmentDate is kept and never written.
//
// HTTP for every user action (creation, authorization, lifecycle, list,
// history, conversion). Reminder delivery in-process against the compiled
// NotificationsService / outbox worker with an INJECTED clock and CAPTURED
// e-mail (in-memory recorder; the run refuses to start when a delivery key is
// configured). Every appointment and reminder is in 2028, after the fixture
// server's clock, so the server's own one-minute reminder tick never delivers
// a test reminder. Each delivery test owns its own month, in file order, and
// the non-delivery tests create no reminder that stays pending, so a scan
// never reaches a reminder of another test. All data is synthetic (P6A_*).
import { after, before } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secTest, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, tokenFor, listOf, payloadOf } from '../lib/http.mjs';
import { q, one, closeDb } from '../lib/db.mjs';
import { p2id, employee, applicant, cloneRow, codeOf } from '../lib/phase2.mjs';
import { backendRequire, BACKEND_DIR, dbUrl, readEnvFile } from '../lib/paths.mjs';
import { APPROVED_DATABASES } from '../lib/safety.mjs';

const HR = () => tokenFor('U_A_HR');
const READONLY = () => tokenFor('U_A_READONLY');
const AGENCY = () => tokenFor('U_A_AGENCY');      // Agency Manager of tenant A (agency-side role)
const BHR = () => tokenFor('U_B_HR');

const EVENT = 'APPOINTMENT_REMINDER_DUE';
const at = (iso) => new Date(iso);
const MIN = 60_000;
const NOTES = 'P6A confidential appointment notes — must never leave the appointment';
const LOCATION = 'P6A Synthetic Clinic, Room 7';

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
    P.E_A = await employee('P6A_EA', { tenant: 'A', agency: 'AG_A1', firstName: 'Termin', lastName: 'Zamestnanec' });
    P.E_B = await employee('P6A_EB', { tenant: 'B', agency: 'AG_B1', firstName: 'Termin', lastName: 'Betova' });
    P.C_A = await applicant('P6A_CA', { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Termin', lastName: 'Kandidatka' });
    return P;
  })();
  return seeded;
}
before(seed);
after(async () => { await prisma?.$disconnect().catch(() => {}); await pool?.end().catch(() => {}); await closeDb(); });

const emailOf = (label) => `${label.toLowerCase().replace(/_/g, '.')}@phase6.test`;
/** A synthetic HR Manager of tenant A with its own APPOINTMENT_REMINDER_DUE preference. */
async function staff(label, { inApp = true, email = true, membership = 'ACTIVE' } = {}) {
  const id = await cloneRow('users', ids.U_A_HR, { id: p2id(label), email: emailOf(label), lastName: label });
  await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "updatedAt") VALUES ($1, $2, $3, $4::"MembershipStatus", now(), now()) ON CONFLICT DO NOTHING`,
    [p2id(`${label}_TM`), id, ids.T_A, membership]);
  await q(`INSERT INTO notification_preferences (id, "userId", "updatedAt", preferences) VALUES ($1, $2, now(), $3::jsonb)
           ON CONFLICT ("userId") DO UPDATE SET preferences = EXCLUDED.preferences`,
    [p2id(`${label}_PREF`), id, JSON.stringify({ [EVENT]: { in_app: inApp, email } })]);
  return id;
}

let keySeq = 0;
const key = (label) => `p6a-${label}-${(keySeq += 1)}-${Date.now().toString(36)}`.slice(0, 100);
const create = async (body, token) => api('POST', '/appointments', { token: token ?? await HR(), body });
/** Create one appointment (HTTP), default: the tenant-A employee, responsible U_A_HR, no reminder. */
async function mk(over = {}, token) {
  const body = {
    ownerType: 'EMPLOYEE', ownerId: P.E_A, type: 'MEDICAL_EXAMINATION', date: '2028-01-11', time: '09:00',
    location: LOCATION, notes: NOTES, responsibleUserId: ids.U_A_HR, idempotencyKey: key('mk'), ...over,
  };
  const r = await create(body, token);
  assertOk(r, `create appointment ${body.date} ${body.time}`);
  return payloadOf(r);
}
const row = (id) => one(`SELECT * FROM appointments WHERE id = $1`, [id]);
const events = (id) => q(`SELECT action, version, "actorId", details FROM appointment_events WHERE "appointmentId" = $1 ORDER BY "createdAt", id`, [id]);
const inApp = (id) => q(`SELECT * FROM notifications WHERE params->>'appointmentId' = $1 ORDER BY "createdAt"`, [id]);
const outbox = (id) => q(`SELECT * FROM notification_email_outbox WHERE params->>'appointmentId' = $1 ORDER BY "createdAt"`, [id]);
const pageOf = (r) => { let b = r.body; if (b && b.data && !Array.isArray(b.data) && 'total' in b.data) b = b.data; return b ?? {}; };
const list = async (qs, token) => api('GET', `/appointments?${new URLSearchParams(qs).toString()}`, { token: token ?? await HR() });
const patch = async (id, body, token) => api('PATCH', `/appointments/${id}`, { token: token ?? await HR(), body });
const cancel = async (id, body = {}, token) => api('POST', `/appointments/${id}/cancel`, { token: token ?? await HR(), body });

function services(now, { patch: p } = {}) {
  const config = { get: (k, dflt) => (k === 'FRONTEND_URL' ? 'https://app.phase6.example.test' : k === 'RESEND_API_KEY' ? '' : dflt) };
  const email = new Email(config);
  need(!email.apiKey, 'an e-mail delivery key is configured — refusing to run');
  const sent = [];
  email.sendMail = async (to, subject, html) => { sent.push({ to, subject, html }); return true; };
  const notifications = new Notifications(prisma, undefined);
  notifications.clock = policy.fixedClock(now);
  p?.(notifications);
  const worker = new Worker(prisma, email, { get: () => notifications });
  worker.clock = policy.fixedClock(now);
  return { notifications, worker, sent };
}
const scan = (now, opts) => { const s = services(now, opts); return s.notifications.checkAppointmentReminders({ now }).then((r) => ({ ...r, s })); };
async function drain(s, now) {
  for (let i = 0; i < 400; i += 1) {
    const r = await s.worker.runOnce({ now });
    if (!(r.sent + r.failed + r.cancelled + r.deferred)) break;
  }
}

// ── creation & authorization ────────────────────────────────────────────────
secTest('P6-APT-CREATE-01', { area: 'appointments', sec: ['TW-020', 'BD-35'], title: 'an authorized user creates appointments for a candidate and for an employee (Europe/Bratislava wall time → one instant); history and audit are written without the notes text; a read-only user lists but cannot create' }, async () => {
  await seed();
  const emp = await mk({ date: '2028-01-11', time: '09:00' });
  const cand = await mk({ ownerType: 'APPLICANT', ownerId: P.C_A, type: 'POLICE_REGISTRATION', date: '2028-07-12', time: '14:30' });
  const e = await row(emp.id);
  const c = await row(cand.id);
  violation('INSTANT', e.startsAt.toISOString() === '2028-01-11T08:00:00.000Z' && c.startsAt.toISOString() === '2028-07-12T12:30:00.000Z',
    'the stored instants are the Bratislava wall times (CET in January, CEST in July)', { e: e.startsAt, c: c.startsAt });
  violation('EMPLOYEE_OWNER', e.ownerType === 'EMPLOYEE' && e.employeeId === P.E_A && e.applicantId === null && e.tenantId === ids.T_A, 'employee appointment owned by the employee in its tenant');
  violation('CANDIDATE_OWNER', c.ownerType === 'APPLICANT' && c.applicantId === P.C_A && c.employeeId === null && c.tenantId === ids.T_A, 'candidate appointment owned by the applicant identity (no new person record)');
  violation('FIELDS', e.type === 'MEDICAL_EXAMINATION' && e.location === LOCATION && e.notes === NOTES && e.responsibleUserId === ids.U_A_HR
    && e.status === 'SCHEDULED' && e.version === 1 && e.createdById === ids.U_A_HR && e.timeZone === 'Europe/Bratislava' && e.reminderAt === null,
    'type, location, notes, responsible user, status and attribution are stored', { e });
  const ev = await events(emp.id);
  violation('HISTORY', ev.length === 1 && ev[0].action === 'CREATED' && ev[0].actorId === ids.U_A_HR, 'creation is in the history', { ev });
  const audit = await one(`SELECT * FROM audit_logs WHERE entity = 'Appointment' AND "entityId" = $1 AND action = 'APPOINTMENT_CREATED'`, [emp.id]);
  violation('AUDIT', !!audit && audit.tenantId === ids.T_A && audit.userId === ids.U_A_HR, 'creation is audited in the person\'s tenant', { audit });
  violation('NO_TEXT_IN_HISTORY', !JSON.stringify({ ev, audit }).includes('P6A confidential') && !JSON.stringify({ ev, audit }).includes('Synthetic Clinic'),
    'history / audit never copy the notes or the location text');
  const ro = await READONLY();
  const view = payloadOf(await api('GET', `/appointments/person?ownerType=EMPLOYEE&ownerId=${P.E_A}`, { token: ro }));
  const seen = (view.appointments ?? []).find((x) => x.id === emp.id);
  violation('READER_SEES', !!seen && seen.canEdit === false && view.canCreate === false, 'a read-only user sees the appointment with no action offered', { canCreate: view.canCreate });
  const denied = await create({ ownerType: 'EMPLOYEE', ownerId: P.E_A, type: 'OTHER', date: '2028-01-12', time: '09:00', responsibleUserId: ids.U_A_HR }, ro);
  violation('RO_CANNOT_CREATE', denied.status === 403 && codeOf(denied) === 'APPOINTMENT.NOT_PERMITTED', `read-only creation refused, got ${denied.status} ${codeOf(denied)}`);
  const unknownType = await create({ ownerType: 'EMPLOYEE', ownerId: P.E_A, type: 'SPACE_TRAVEL', date: '2028-01-12', time: '09:00', responsibleUserId: ids.U_A_HR });
  violation('TYPE_ALLOWLIST', unknownType.status === 400, `a type outside the catalog is refused, got ${unknownType.status}`);
  for (const x of [emp, cand]) assertOk(await cancel(x.id, { reason: 'synthetic cleanup' }), 'cleanup');
});

secTest('P6-APT-UPDATE-01', { area: 'appointments', sec: ['TW-020', 'BD-35'], title: 'edit, reschedule, reassign, complete and cancel: versioned, history and audit with actor, no reopening, no physical delete, stale versions refused' }, async () => {
  await seed();
  const hr = await HR();
  const R2 = await staff('P6A_R_UPD2');
  const a = await mk({ date: '2028-01-20', time: '10:00' });
  const nothing = await patch(a.id, { version: 1 });
  violation('NOTHING_TO_CHANGE', nothing.status === 400 && codeOf(nothing) === 'APPOINTMENT.NOTHING_TO_CHANGE', `an empty change is refused, got ${nothing.status} ${codeOf(nothing)}`);
  const u1 = await patch(a.id, { version: 1, type: 'TRAINING', location: 'P6A Room 2', notes: null });
  assertOk(u1, 'edit fields');
  violation('EDITED', payloadOf(u1).version === 2 && payloadOf(u1).type === 'TRAINING' && payloadOf(u1).notes === null && payloadOf(u1).location === 'P6A Room 2', 'fields edited, version 2');
  const stale = await patch(a.id, { version: 1, time: '11:00', date: '2028-01-20' });
  violation('STALE_VERSION', stale.status === 409 && codeOf(stale) === 'APPOINTMENT.CHANGED', `a stale version is refused, got ${stale.status} ${codeOf(stale)}`);
  assertOk(await patch(a.id, { version: 2, date: '2028-01-21', time: '11:15', responsibleUserId: R2 }), 'reschedule + reassign');
  const db = await row(a.id);
  violation('RESCHEDULED', db.localDate === '2028-01-21' && db.localTime === '11:15' && db.startsAt.toISOString() === '2028-01-21T10:15:00.000Z' && db.responsibleUserId === R2 && db.version === 3,
    'the new date, time and responsible user are stored', { db });
  assertOk(await api('POST', `/appointments/${a.id}/complete`, { token: hr, body: { version: 3 } }), 'complete');
  const again = await api('POST', `/appointments/${a.id}/complete`, { token: hr, body: {} });
  violation('ALREADY_CLOSED', again.status === 409 && codeOf(again) === 'APPOINTMENT.ALREADY_CLOSED', `a second completion is refused, got ${again.status} ${codeOf(again)}`);
  const reopen = await patch(a.id, { version: 4, time: '12:00', date: '2028-01-21' });
  violation('NO_REOPEN', reopen.status === 409 && codeOf(reopen) === 'APPOINTMENT.ALREADY_CLOSED', `a completed appointment cannot be edited, got ${reopen.status}`);
  const b = await mk({ date: '2028-01-22', time: '08:00' });
  const long = await cancel(b.id, { reason: 'x'.repeat(501) });
  violation('REASON_BOUNDED', long.status === 400, `an over-long reason is refused, got ${long.status}`);
  assertOk(await cancel(b.id, { reason: 'synthetic: no longer needed' }), 'cancel');
  const cb = await row(b.id);
  violation('CANCELLED_KEPT', cb.status === 'CANCELLED' && cb.cancelledById === ids.U_A_HR && cb.cancelReason === 'synthetic: no longer needed' && cb.notes === NOTES,
    'a cancelled appointment is kept with its data and attribution');
  const del = await api('DELETE', `/appointments/${b.id}`, { token: hr });
  violation('NO_PHYSICAL_DELETE', del.status === 404 && !!(await row(b.id)), 'there is no delete endpoint; the row stays', { status: del.status });
  const seq = (await events(a.id)).map((e) => `${e.action}:${e.version}`).join();
  violation('HISTORY', seq === 'CREATED:1,UPDATED:2,RESCHEDULED:3,REASSIGNED:3,COMPLETED:4', 'every change is in the history', { seq });
  const ev = await events(a.id);
  violation('UPDATED_FIELDS', JSON.stringify(ev[1].details?.fields?.slice().sort()) === JSON.stringify(['location', 'notes', 'type']) && !JSON.stringify(ev).includes('P6A confidential'),
    'the edit names the changed fields, never their text', { details: ev[1].details });
  const audit = (await q(`SELECT action FROM audit_logs WHERE entity = 'Appointment' AND "entityId" = $1 ORDER BY "createdAt"`, [a.id])).map((x) => x.action).join();
  violation('AUDIT', audit === 'APPOINTMENT_CREATED,APPOINTMENT_UPDATED,APPOINTMENT_RESCHEDULED,APPOINTMENT_REASSIGNED,APPOINTMENT_COMPLETED', 'every change is audited', { audit });
  const hist = listOf(await api('GET', `/appointments/${a.id}/history`, { token: await READONLY() }));
  violation('HISTORY_READABLE', hist.length === 5, 'a reader sees the history', { n: hist.length });
});

secTest('P6-APT-LIST-01', { area: 'appointments', sec: ['TW-020', 'BD-35', 'BD-05'], title: 'the list: tenant scope and person-type permission before filters and pagination; filters by person, date range, type, status, responsible user and person type; stable pagination with a total' }, async () => {
  await seed();
  const person = await employee('P6A_LIST', { tenant: 'A', agency: 'AG_A1', firstName: 'Filtrovana', lastName: 'Zoznamova' });
  const R = await staff('P6A_R_LIST');
  const made = [];
  for (let i = 0; i < 5; i += 1) {
    made.push(await mk({ ownerId: person, date: `2028-02-0${i + 1}`, time: '09:00', type: i % 2 ? 'TRAINING' : 'INTERVIEW', responsibleUserId: i < 2 ? R : ids.U_A_HR }));
  }
  assertOk(await cancel(made[4].id), 'cancel one');
  const cand = await mk({ ownerType: 'APPLICANT', ownerId: P.C_A, date: '2028-02-03', time: '10:00', type: 'INTERVIEW' });
  const foreign = await mk({ ownerId: P.E_B, date: '2028-02-03', time: '09:00', responsibleUserId: ids.U_B_HR }, await BHR());
  const ids5 = made.map((m) => m.id);
  const all = pageOf(await list({ search: 'Filtrovana Zoznamova', limit: '100' }));
  violation('PERSON_SEARCH', all.total === 5 && all.data.every((x) => ids5.includes(x.id)), 'the person search finds exactly that person\'s appointments', { total: all.total });
  const scheduled = pageOf(await list({ search: 'Zoznamova', status: 'SCHEDULED' }));
  violation('STATUS', scheduled.total === 4 && !scheduled.data.some((x) => x.id === made[4].id), 'the status filter', { total: scheduled.total });
  const range = pageOf(await list({ search: 'Zoznamova', from: '2028-02-02', to: '2028-02-03' }));
  violation('DATE_RANGE', range.total === 2 && range.data.map((x) => x.localDate).join() === '2028-02-02,2028-02-03', 'the inclusive date range, ordered by time', { got: range.data?.map((x) => x.localDate) });
  const typ = pageOf(await list({ search: 'Zoznamova', type: 'TRAINING' }));
  violation('TYPE', typ.total === 2 && typ.data.every((x) => x.type === 'TRAINING'), 'the type filter');
  const resp = pageOf(await list({ search: 'Zoznamova', responsibleUserId: R }));
  violation('RESPONSIBLE', resp.total === 2 && resp.data.every((x) => x.responsible?.id === R), 'the responsible-user filter');
  const byOwner = pageOf(await list({ ownerId: person }));
  violation('PERSON_ID', byOwner.total === 5, 'the person-id filter');
  const types = pageOf(await list({ ownerType: 'APPLICANT', from: '2028-02-03', to: '2028-02-03' }));
  violation('PERSON_TYPE', types.data.some((x) => x.id === cand.id) && !types.data.some((x) => ids5.includes(x.id)), 'the person-type filter');
  // Pagination: pages are disjoint and complete; the total is the scoped, filtered count.
  const p1 = pageOf(await list({ search: 'Zoznamova', limit: '2', page: '1' }));
  const p2 = pageOf(await list({ search: 'Zoznamova', limit: '2', page: '2' }));
  const p3 = pageOf(await list({ search: 'Zoznamova', limit: '2', page: '3' }));
  const seen = [...p1.data, ...p2.data, ...p3.data].map((x) => x.id);
  violation('PAGINATION', p1.total === 5 && p1.totalPages === 3 && seen.length === 5 && new Set(seen).size === 5 && seen.every((x) => ids5.includes(x)),
    'three disjoint pages of 2, 2, 1', { total: p1.total, seen });
  const big = await list({ limit: '500' });
  violation('PAGE_BOUND', big.status === 400, `a page size over 100 is refused, got ${big.status}`);
  // Scope before filters: a foreign appointment never appears, whatever the filter.
  const hrAll = pageOf(await list({ from: '2028-02-03', to: '2028-02-03', limit: '100' }));
  const hrById = pageOf(await list({ ownerId: P.E_B }));
  violation('FOREIGN_EXCLUDED', !hrAll.data.some((x) => x.id === foreign.id) && hrById.total === 0, 'tenant B\'s appointment is outside tenant A\'s list, even when asked for by person id');
  const bAll = pageOf(await list({ from: '2028-02-01', to: '2028-02-05', limit: '100' }, await BHR()));
  violation('FOREIGN_EXCLUDED_B', bAll.data.some((x) => x.id === foreign.id) && !bAll.data.some((x) => ids5.includes(x.id) || x.id === cand.id), 'tenant B sees only its own');
  for (const x of [...made.slice(0, 4), cand]) assertOk(await cancel(x.id), 'cleanup');
  assertOk(await cancel(foreign.id, {}, await BHR()), 'cleanup B');
});

secTest('P6-APT-TIME-01', { area: 'appointments', sec: ['TW-020', 'BD-35'], title: 'Europe/Bratislava: invalid, nonexistent (spring) and ambiguous (autumn) times are refused or explicitly disambiguated; past and too-far times refused; the reminder must be complete, in the future and not after the start' }, async () => {
  await seed();
  const base = { ownerType: 'EMPLOYEE', ownerId: P.E_A, type: 'OTHER', responsibleUserId: ids.U_A_HR };
  const bad = async (body, code, label) => {
    const r = await create({ ...base, ...body });
    violation('TIME_REFUSED', r.status === 400 && (code === null || codeOf(r) === code), `${label}: expected 400 ${code ?? ''}, got ${r.status} ${codeOf(r)}`);
    return r;
  };
  const before = (await one(`SELECT count(*)::int AS n FROM appointments WHERE "employeeId" = $1`, [P.E_A])).n;
  await bad({ date: '2028-02-30', time: '09:00' }, 'APPOINTMENT.TIME_INVALID', '30 February');
  await bad({ date: '2028-03-01', time: '24:00' }, 'APPOINTMENT.TIME_INVALID', '24:00');
  await bad({ date: '2028-03-01', time: '9:00' }, null, 'malformed time');
  await bad({ date: '2028-03-26', time: '02:30' }, 'APPOINTMENT.TIME_NONEXISTENT', 'spring-forward gap');
  const amb = await bad({ date: '2028-10-29', time: '02:30' }, 'APPOINTMENT.TIME_AMBIGUOUS', 'autumn overlap');
  violation('AMBIGUOUS_OPTIONS', amb.body?.params?.earlier === '2028-10-29T00:30:00.000Z' && amb.body?.params?.later === '2028-10-29T01:30:00.000Z',
    'the ambiguous answer names both instants', { params: amb.body?.params });
  await bad({ date: '2020-01-01', time: '09:00' }, 'APPOINTMENT.TIME_IN_PAST', 'past');
  await bad({ date: '2035-01-01', time: '09:00' }, 'APPOINTMENT.TIME_TOO_FAR', 'too far');
  await bad({ date: '2028-03-01', time: '09:00', reminderDate: '2028-02-28' }, 'APPOINTMENT.REMINDER_TIME_INVALID', 'reminder date without time');
  await bad({ date: '2028-03-01', time: '09:00', reminderDate: '2028-03-01', reminderTime: '09:01' }, 'APPOINTMENT.REMINDER_AFTER_START', 'reminder after the start');
  await bad({ date: '2028-03-01', time: '09:00', reminderDate: '2020-03-01', reminderTime: '09:00' }, 'APPOINTMENT.REMINDER_IN_PAST', 'reminder in the past');
  await bad({ date: '2028-10-30', time: '09:00', reminderDate: '2028-10-29', reminderTime: '02:30' }, 'APPOINTMENT.REMINDER_TIME_AMBIGUOUS', 'ambiguous reminder');
  const after1 = (await one(`SELECT count(*)::int AS n FROM appointments WHERE "employeeId" = $1`, [P.E_A])).n;
  violation('NOTHING_WRITTEN', after1 === before, 'no row for a refused time');
  const e = await mk({ date: '2028-10-29', time: '02:30', disambiguation: 'EARLIER', type: 'OTHER' });
  const l = await mk({ date: '2028-10-29', time: '02:30', disambiguation: 'LATER', type: 'OTHER' });
  violation('DISAMBIGUATED', (await row(e.id)).startsAt.toISOString() === '2028-10-29T00:30:00.000Z' && (await row(l.id)).startsAt.toISOString() === '2028-10-29T01:30:00.000Z',
    'EARLIER / LATER select the two instants');
  const atStart = await mk({ date: '2028-03-02', time: '09:00', reminderDate: '2028-03-02', reminderTime: '09:00' });
  violation('REMINDER_AT_START', (await row(atStart.id)).reminderAt.toISOString() === (await row(atStart.id)).startsAt.toISOString(), 'a reminder exactly at the start is allowed');
  for (const x of [e, l, atStart]) assertOk(await cancel(x.id), 'cleanup');
});

secTest('P6-APT-RESPONSIBLE-01', { area: 'appointments', sec: ['TW-020', 'BD-35'], title: 'unknown, inactive, foreign-tenant, removed, role-less and agency-side responsible users are refused and nothing is written; the picker offers eligible users only' }, async () => {
  await seed();
  const inactive = await staff('P6A_R_INACTIVE');
  await q(`UPDATE users SET status = 'INACTIVE' WHERE id = $1`, [inactive]);
  const removed = await staff('P6A_R_REMOVED', { membership: 'REMOVED' });
  const noRole = await cloneRow('users', ids.U_B_HR, { id: p2id('P6A_R_NOROLE'), email: emailOf('P6A_R_NOROLE'), lastName: 'P6A_R_NOROLE' });
  await q(`INSERT INTO tenant_memberships (id, "userId", "tenantId", status, "joinedAt", "updatedAt") VALUES ($1, $2, $3, 'ACTIVE'::"MembershipStatus", now(), now()) ON CONFLICT DO NOTHING`,
    [p2id('P6A_R_NOROLE_TM'), noRole, ids.T_A]);
  const before = (await one(`SELECT count(*)::int AS n FROM appointments WHERE "employeeId" = $1`, [P.E_A])).n;
  const cases = [
    ['missing', {}, 400, null],
    ['unknown', { responsibleUserId: p2id('P6A_NOBODY') }, 400, 'APPOINTMENT.RESPONSIBLE_INVALID'],
    ['inactive', { responsibleUserId: inactive }, 400, 'APPOINTMENT.RESPONSIBLE_INVALID'],
    ['other tenant', { responsibleUserId: ids.U_B_HR }, 400, 'APPOINTMENT.RESPONSIBLE_NOT_AUTHORIZED'],
    ['removed membership', { responsibleUserId: removed }, 400, 'APPOINTMENT.RESPONSIBLE_NOT_AUTHORIZED'],
    ['member without a tenant role', { responsibleUserId: noRole }, 400, 'APPOINTMENT.RESPONSIBLE_NOT_AUTHORIZED'],
    ['agency-side role', { responsibleUserId: ids.U_A_AGENCY }, 400, 'APPOINTMENT.RESPONSIBLE_NOT_AUTHORIZED'],
  ];
  for (const [label, extra, status, code] of cases) {
    const r = await create({ ownerType: 'EMPLOYEE', ownerId: P.E_A, type: 'OTHER', date: '2028-03-04', time: '10:00', ...extra });
    violation('RESPONSIBLE_REFUSED', r.status === status && (!code || codeOf(r) === code), `${label}: expected ${status} ${code ?? ''}, got ${r.status} ${codeOf(r)}`);
  }
  const after1 = (await one(`SELECT count(*)::int AS n FROM appointments WHERE "employeeId" = $1`, [P.E_A])).n;
  violation('NOTHING_WRITTEN', after1 === before, 'no appointment for a refused responsible user');
  const a = await mk({ date: '2028-03-05', time: '10:00' });
  const re = await patch(a.id, { version: 1, responsibleUserId: ids.U_B_HR });
  violation('REASSIGN_REFUSED', re.status === 400 && codeOf(re) === 'APPOINTMENT.RESPONSIBLE_NOT_AUTHORIZED' && (await row(a.id)).responsibleUserId === ids.U_A_HR,
    `a foreign reassignment is refused, got ${re.status} ${codeOf(re)}`);
  const opts = listOf(await api('GET', `/appointments/responsible-options?ownerType=EMPLOYEE&ownerId=${P.E_A}`, { token: await HR() }));
  violation('PICKER', opts.some((u) => u.id === ids.U_A_HR) && !opts.some((u) => [ids.U_B_HR, inactive, removed, noRole, ids.U_A_AGENCY].includes(u.id)),
    'the picker offers active internal members with access only');
  violation('PICKER_MINIMAL', opts.every((u) => Object.keys(u).sort().join() === 'firstName,id,lastName'), 'the picker exposes names only', { sample: opts[0] });
  assertOk(await cancel(a.id), 'cleanup');
});

secTest('P6-APT-FOREIGN-01', { area: 'appointments', sec: ['TW-020', 'BD-35', 'BD-05', 'BD-10'], title: 'a foreign tenant can neither create, list, read, read history of, nor change another tenant\'s appointments — also not through an employee-sharing grant; agency-side roles have no appointment access' }, async () => {
  await seed();
  const a = await mk({ date: '2028-03-06', time: '09:00' });
  const b = await BHR();
  const c1 = await create({ ownerType: 'EMPLOYEE', ownerId: P.E_A, type: 'OTHER', date: '2028-03-06', time: '10:00', responsibleUserId: ids.U_B_HR }, b);
  violation('FOREIGN_CREATE', c1.status === 404, `B cannot create on A's employee, got ${c1.status}`);
  const probes = async (token, label) => {
    for (const [m, path, body] of [
      ['GET', `/appointments/${a.id}`], ['GET', `/appointments/${a.id}/history`],
      ['PATCH', `/appointments/${a.id}`, { version: 1, time: '11:00', date: '2028-03-06' }],
      ['POST', `/appointments/${a.id}/complete`, {}], ['POST', `/appointments/${a.id}/cancel`, {}],
      ['GET', `/appointments/person?ownerType=EMPLOYEE&ownerId=${P.E_A}`],
      ['GET', `/appointments/responsible-options?ownerType=EMPLOYEE&ownerId=${P.E_A}`],
    ]) {
      const r = await api(m, path, { token, body });
      violation('FOREIGN_HIDDEN', r.status === 404, `${label} ${m} ${path}: must get 404, got ${r.status}`);
    }
    const listed = pageOf(await list({ limit: '100', from: '2028-03-06', to: '2028-03-06' }, token));
    violation('FOREIGN_LIST', !(listed.data ?? []).some((x) => x.id === a.id), `${label}: no foreign appointment in a list`);
  };
  await probes(b, 'tenant B');
  // An employee-sharing grant (BD-10) for tenant B's agency gives NO appointment access.
  await q(`INSERT INTO employee_agency_access (id, "employeeId", "agencyId", "canView", "canEdit") VALUES ($1, $2, $3, true, true) ON CONFLICT DO NOTHING`, [p2id('P6A_EAA'), P.E_A, ids.AG_B1]);
  try {
    await probes(b, 'tenant B with a sharing grant');
  } finally {
    await q(`DELETE FROM employee_agency_access WHERE id = $1`, [p2id('P6A_EAA')]);
  }
  const still = await row(a.id);
  violation('UNCHANGED', still.status === 'SCHEDULED' && still.version === 1, 'the appointment is unchanged');
  // Agency-side role of the same tenant.
  const ag = await AGENCY();
  const al = await list({}, ag);
  const ap = await api('GET', `/appointments/person?ownerType=EMPLOYEE&ownerId=${P.E_A}`, { token: ag });
  const ac = await create({ ownerType: 'EMPLOYEE', ownerId: P.E_A, type: 'OTHER', date: '2028-03-06', time: '12:00', responsibleUserId: ids.U_A_HR }, ag);
  const ag1 = await api('GET', `/appointments/${a.id}`, { token: ag });
  violation('AGENCY_NO_ACCESS', al.status === 403 && [403, 404].includes(ap.status) && [403, 404].includes(ac.status) && [403, 404].includes(ag1.status),
    'an agency-side user has no appointment access', { list: al.status, person: ap.status, create: ac.status, get: ag1.status });
  assertOk(await cancel(a.id), 'cleanup');
});

secTest('P6-APT-CONCURRENT-01', { area: 'appointments', sec: ['TW-020', 'BD-35'], title: 'retries and concurrent submissions make ONE appointment: the same key returns the first appointment, a reused key with another payload is refused, concurrent identical submissions with different keys create one' }, async () => {
  await seed();
  const person = await employee('P6A_CONC', { tenant: 'A', agency: 'AG_A1', firstName: 'Subezna', lastName: 'Ziadost' });
  const body = { ownerType: 'EMPLOYEE', ownerId: person, type: 'INTERVIEW', date: '2028-03-08', time: '09:00', responsibleUserId: ids.U_A_HR, idempotencyKey: key('same') };
  const hr = await HR();
  const rs = await Promise.all(Array.from({ length: 5 }, () => create(body, hr)));
  const okIds = rs.filter((r) => r.status === 201 || r.status === 200).map((r) => payloadOf(r).id);
  const rows1 = await q(`SELECT id FROM appointments WHERE "employeeId" = $1`, [person]);
  violation('ONE_PER_KEY', rows1.length === 1 && okIds.length === 5 && okIds.every((x) => x === rows1[0].id),
    'five concurrent submissions with one key: one appointment, every answer names it', { statuses: rs.map((r) => r.status), n: rows1.length });
  const retry = await create(body, hr);
  violation('RETRY', (retry.status === 201 || retry.status === 200) && payloadOf(retry).id === rows1[0].id, 'a retried request returns the same appointment');
  const reuse = await create({ ...body, time: '10:00' }, hr);
  violation('KEY_REUSED', reuse.status === 409 && codeOf(reuse) === 'APPOINTMENT.IDEMPOTENCY_KEY_REUSED', `a key reused for another appointment is refused, got ${reuse.status} ${codeOf(reuse)}`);
  const other = { ...body, date: '2028-03-09' };
  const rs2 = await Promise.all(Array.from({ length: 4 }, (_, i) => create({ ...other, idempotencyKey: key(`dup${i}`) }, hr)));
  const created = rs2.filter((r) => r.status === 201 || r.status === 200);
  const dup = rs2.filter((r) => r.status === 409 && codeOf(r) === 'APPOINTMENT.DUPLICATE');
  const rows2 = await q(`SELECT id FROM appointments WHERE "employeeId" = $1 AND "localDate" = '2028-03-09'`, [person]);
  violation('ONE_PER_SLOT', rows2.length === 1 && created.length === 1 && dup.length === 3,
    'concurrent identical submissions with different keys: one appointment, the others are duplicates', { statuses: rs2.map((r) => `${r.status} ${codeOf(r) ?? ''}`) });
  violation('ONE_EVENT_EACH', (await q(`SELECT count(*)::int AS n FROM appointment_events e JOIN appointments a ON a.id = e."appointmentId" WHERE a."employeeId" = $1`, [person]))[0].n === 2,
    'one CREATED history entry per appointment');
  for (const x of [...rows1, ...rows2]) assertOk(await cancel(x.id), 'cleanup');
});

// ── reminders ───────────────────────────────────────────────────────────────
const T_DUE = at('2028-04-04T07:00:00Z'); // Tue 09:00 CEST
secTest('P6-APT-REMINDER-01', { area: 'notifications', sec: ['TW-020', 'BD-35', 'P6-NOTIFICATION-SCHEMA'], title: 'nothing before the reminder time; at it ONE in-app notification and ONE e-mail to the responsible user, generic (no notes, location, type or name), linked to the profile; repeated and concurrent scans add nothing' }, async () => {
  await seed();
  const R = await staff('P6A_R_DUE');
  const a = await mk({ date: '2028-04-05', time: '10:00', responsibleUserId: R, reminderDate: '2028-04-04', reminderTime: '09:00' });
  const db0 = await row(a.id);
  violation('REMINDER_STORED', db0.reminderAt.toISOString() === T_DUE.toISOString() && db0.reminderVersion === 1 && db0.reminderDispatchedVersion === null, 'the explicit reminder instant is stored');
  await scan(new Date(T_DUE.getTime() - MIN));
  violation('NOT_BEFORE_DUE', (await inApp(a.id)).length === 0 && (await outbox(a.id)).length === 0 && (await row(a.id)).reminderDispatchedVersion === null,
    'nothing is claimed or sent a minute before the reminder time');
  await Promise.all([scan(T_DUE), scan(T_DUE)]);
  const ia = await inApp(a.id);
  const ob = await outbox(a.id);
  violation('ONCE', ia.length === 1 && ob.length === 1, `exactly one in-app and one e-mail, got ${ia.length} / ${ob.length}`);
  violation('RECIPIENT', ia[0].userId === R && ob[0].userId === R && ia[0].tenantId === ids.T_A && ob[0].tenantId === ids.T_A, 'to the responsible user, in the appointment tenant');
  violation('LINK', ia[0].relatedEntity === 'EMPLOYEE' && ia[0].relatedEntityId === P.E_A, 'the notification links to the profile');
  violation('EVENT', ia[0].eventType === EVENT && ob[0].eventType === EVENT && ob[0].eventClass === 'SCHEDULED', 'APPOINTMENT_REMINDER_DUE, class SCHEDULED');
  violation('DATE_TIME', ia[0].params?.dueLocal === '2028-04-05 10:00', 'the notification carries the appointment date and time', { params: ia[0].params });
  const blob = JSON.stringify({ ia, ob });
  violation('NO_LEAK', !blob.includes('P6A confidential') && !blob.includes('Synthetic Clinic') && !blob.includes('Zamestnanec') && !blob.includes('MEDICAL'),
    'no notes, location, type or person name in the notification / outbox');
  const db = await row(a.id);
  violation('SETTLED', db.reminderDispatchedVersion === 1 && db.reminderDeliveredAt && !db.reminderSuppressedAt && db.status === 'SCHEDULED', 'the reminder version is recorded as delivered once');
  violation('ONE_EVENT', (await events(a.id)).filter((x) => x.action === 'REMINDER_DISPATCHED').length === 1, 'one REMINDER_DISPATCHED history entry');
  await scan(new Date(T_DUE.getTime() + 10 * MIN));
  violation('IDEMPOTENT', (await inApp(a.id)).length === 1 && (await outbox(a.id)).length === 1, 'a later scan adds nothing');
  const s = services(T_DUE);
  await drain(s, T_DUE);
  const mail = s.sent.filter((m) => m.to === emailOf('P6A_R_DUE'));
  violation('MAIL_SENT', mail.length === 1 && !mail[0].html.includes('P6A confidential') && !mail[0].html.includes('Zamestnanec'), 'one e-mail, without the notes or the name', { n: mail.length });
  const view = payloadOf(await api('GET', `/appointments/${a.id}`, { token: await HR() }));
  violation('STATE_SHOWN', view.reminder?.state === 'SENT', 'the appointment shows the reminder as sent', { reminder: view.reminder });
  // Preferences: none → nothing delivered, still settled.
  const Rn = await staff('P6A_R_NONE', { inApp: false, email: false });
  const b = await mk({ date: '2028-04-05', time: '11:00', responsibleUserId: Rn, reminderDate: '2028-04-04', reminderTime: '09:30' });
  await scan(new Date(T_DUE.getTime() + 31 * MIN));
  violation('PREFERENCE_NONE', (await inApp(b.id)).length === 0 && (await outbox(b.id)).length === 0 && (await row(b.id)).reminderDispatchedVersion === 1,
    'a responsible user who turned the event off gets nothing; the version settles');
  for (const x of [a, b]) assertOk(await cancel(x.id), 'cleanup');
});

const T_LIFE = at('2028-05-02T07:00:00Z'); // Tue 09:00 CEST
secTest('P6-APT-REMINDER-02', { area: 'notifications', sec: ['TW-020', 'BD-35'], title: 'cancelled / completed appointments and removed reminders are never reminded; a rescheduled or reassigned appointment is reminded once, for the new schedule and recipient only; a queued e-mail of a cancelled appointment is cancelled before delivery' }, async () => {
  await seed();
  const R = await staff('P6A_R_LIFE');
  const R2 = await staff('P6A_R_LIFE2');
  const hr = await HR();
  const rem = { reminderDate: '2028-05-02', reminderTime: '09:00', responsibleUserId: R };
  const cancelled = await mk({ date: '2028-05-03', time: '09:00', ...rem });
  const completed = await mk({ date: '2028-05-03', time: '10:00', ...rem });
  const cleared = await mk({ date: '2028-05-03', time: '11:00', ...rem });
  const moved = await mk({ date: '2028-05-03', time: '12:00', ...rem });
  const handed = await mk({ date: '2028-05-03', time: '13:00', ...rem });
  const startMoved = await mk({ date: '2028-05-03', time: '14:00', ...rem });
  assertOk(await cancel(cancelled.id, { reason: 'synthetic' }), 'cancel');
  assertOk(await api('POST', `/appointments/${completed.id}/complete`, { token: hr, body: {} }), 'complete');
  assertOk(await patch(cleared.id, { version: 1, clearReminder: true }), 'remove the reminder');
  assertOk(await patch(moved.id, { version: 1, reminderDate: '2028-05-02', reminderTime: '11:00' }), 'move the reminder');
  assertOk(await patch(handed.id, { version: 1, responsibleUserId: R2 }), 'reassign');
  assertOk(await patch(startMoved.id, { version: 1, date: '2028-05-04', time: '14:00' }), 'reschedule the appointment (reminder unchanged)');
  const rv = await row(startMoved.id);
  violation('VERSION_RAISED', rv.reminderVersion === 2 && (await row(handed.id)).reminderVersion === 2 && (await row(moved.id)).reminderVersion === 2,
    'a reschedule, a reassignment and a new reminder time each start a new reminder version');
  await scan(T_LIFE);
  violation('CLOSED_NOT_SENT', (await inApp(cancelled.id)).length + (await outbox(cancelled.id)).length + (await inApp(completed.id)).length + (await outbox(completed.id)).length === 0,
    'cancelled and completed appointments are never reminded');
  violation('CLEARED_NOT_SENT', (await inApp(cleared.id)).length === 0 && (await row(cleared.id)).reminderAt === null, 'a removed reminder is never sent');
  violation('OLD_TIME_NOT_SENT', (await inApp(moved.id)).length === 0, 'the old reminder time sends nothing');
  const h = await inApp(handed.id);
  violation('NEW_RECIPIENT_ONLY', h.length === 1 && h[0].userId === R2 && h[0].params?.lifecycle === 'v2', 'a reassigned appointment reminds the new responsible user once (version 2)', { to: h.map((x) => x.userId) });
  const sm = await inApp(startMoved.id);
  violation('NEW_SCHEDULE', sm.length === 1 && sm[0].params?.dueLocal === '2028-05-04 14:00' && sm[0].params?.lifecycle === 'v2', 'a rescheduled appointment is reminded with its new date and time', { params: sm[0]?.params });
  await scan(new Date(T_LIFE.getTime() + 2 * 3600_000));
  const mv = await inApp(moved.id);
  violation('MOVED_SENT_ONCE', mv.length === 1 && mv[0].params?.lifecycle === 'v2', 'the moved reminder is sent once at its new time');
  violation('NO_DOUBLE', (await inApp(handed.id)).length === 1 && (await inApp(startMoved.id)).length === 1, 'nothing is sent twice');
  // Queued, then the appointment is cancelled: the e-mail is not delivered.
  const q1 = await mk({ date: '2028-05-03', time: '15:00', ...rem, reminderTime: '12:00' });
  const T3 = new Date(T_LIFE.getTime() + 3 * 3600_000);
  await scan(T3);
  violation('QUEUED', (await outbox(q1.id)).length === 1 && (await outbox(q1.id))[0].status === 'PENDING', 'the e-mail is queued');
  assertOk(await cancel(q1.id, { reason: 'synthetic: cancelled after the reminder was queued' }), 'cancel after queue');
  const s = services(T3);
  await drain(s, T3);
  const o = (await outbox(q1.id))[0];
  violation('STALE_EMAIL_CANCELLED', o.status === 'CANCELLED' && /SUBJECT_INELIGIBLE/.test(o.lastError ?? '') && !s.sent.some((m) => m.to === emailOf('P6A_R_LIFE') && m.html.includes('15:00')),
    'the queued e-mail of a cancelled appointment is cancelled before delivery', { status: o.status, lastError: o.lastError });
  const hist = listOf(await api('GET', `/appointments/${handed.id}/history`, { token: hr })).map((e) => e.action).join();
  violation('HISTORY', hist === 'CREATED,REASSIGNED,REMINDER_DISPATCHED', 'the history shows the reminder delivery', { hist });
  for (const x of [cleared, moved, handed, startMoved]) assertOk(await cancel(x.id), 'cleanup');
});

const T_SUPP = at('2028-06-06T07:00:00Z'); // Tue
secTest('P6-APT-REMINDER-03', { area: 'notifications', sec: ['TW-020', 'BD-35', 'R-4'], title: 'a responsible user who lost membership or was deactivated is not reminded (suppressed with its reason, never reassigned); a crash inside the claim rolls back and a restarted scan delivers once; a Saturday reminder\'s e-mail waits for Monday' }, async () => {
  await seed();
  const Rrev = await staff('P6A_R_REVOKED');
  const Rina = await staff('P6A_R_DEACT');
  const Rret = await staff('P6A_R_RETRY');
  const rem = { reminderDate: '2028-06-06', reminderTime: '09:00' };
  const aRev = await mk({ date: '2028-06-07', time: '09:00', responsibleUserId: Rrev, ...rem });
  const aIna = await mk({ date: '2028-06-07', time: '10:00', responsibleUserId: Rina, ...rem });
  await q(`UPDATE tenant_memberships SET status = 'REMOVED' WHERE "userId" = $1`, [Rrev]);
  await q(`UPDATE users SET status = 'INACTIVE' WHERE id = $1`, [Rina]);
  await scan(T_SUPP);
  for (const [a, reason, who] of [[aRev, 'RESPONSIBLE_NOT_AUTHORIZED', Rrev], [aIna, 'RESPONSIBLE_INACTIVE', Rina]]) {
    const db = await row(a.id);
    violation('SUPPRESSED', db.reminderSuppressedReason === reason && db.reminderDispatchedVersion === 1 && !db.reminderDeliveredAt && db.status === 'SCHEDULED',
      `${reason}: suppressed with its reason`, { got: db.reminderSuppressedReason });
    violation('NOT_DELIVERED', (await inApp(a.id)).length === 0 && (await outbox(a.id)).length === 0, `${reason}: nothing delivered`);
    violation('NOT_REASSIGNED', db.responsibleUserId === who, `${reason}: the responsible user is unchanged`);
    violation('HISTORY', (await events(a.id)).some((e) => e.action === 'REMINDER_SUPPRESSED' && e.details?.reason === reason), `${reason}: in the history`);
  }
  const aRet = await mk({ date: '2028-06-07', time: '11:00', responsibleUserId: Rret, reminderDate: '2028-06-06', reminderTime: '10:00' });
  const T2 = new Date(T_SUPP.getTime() + 3600_000);
  await scan(T2, { patch: (ns) => { ns.insertOutboxInTx = async () => { throw new Error('synthetic crash inside the claim'); }; } });
  violation('ROLLED_BACK', (await outbox(aRet.id)).length === 0 && (await row(aRet.id)).reminderDispatchedVersion === null && (await inApp(aRet.id)).length === 1,
    'a crash inside the e-mail claim leaves no claim behind and the reminder due');
  await scan(new Date(T2.getTime() + 5 * MIN));
  violation('RECOVERED', (await inApp(aRet.id)).length === 1 && (await outbox(aRet.id)).length === 1 && (await row(aRet.id)).reminderDispatchedVersion === 1,
    'the restarted scan sends the e-mail once and does not repeat the in-app notification');
  // Weekend: Saturday 2028-06-10 10:00 CEST.
  const Rw = await staff('P6A_R_WKND');
  const T_SAT = at('2028-06-10T08:00:00Z');
  const w = await mk({ date: '2028-06-12', time: '09:00', responsibleUserId: Rw, reminderDate: '2028-06-10', reminderTime: '10:00' });
  await scan(T_SAT);
  const ob = await outbox(w.id);
  const monday = policy.weekendDeferralUntil(T_SAT);
  violation('WEEKEND', (await inApp(w.id)).length === 1 && ob.length === 1 && ob[0].deferredReason === 'WEEKEND' && new Date(ob[0].notBefore).getTime() === monday.getTime(),
    'in-app at once, the e-mail deferred to Monday 08:00 Europe/Bratislava', { notBefore: ob[0]?.notBefore });
  for (const x of [aRev, aIna, aRet, w]) assertOk(await cancel(x.id), 'cleanup');
});

// ── conversion ──────────────────────────────────────────────────────────────
const ADDRESS = { homeAddress: { line1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' } };
const EMERGENCY = { emergencyFirstName: 'Ada', emergencyLastName: 'Synthetic', emergencyPhone: '+421 900 000 099' };
const CONVERT_BODY = { addressLine1: '1 Synthetic Lane', city: 'Testville', country: 'Testland', postalCode: '00001' };
const candidate = (label) => applicant(label, { tenant: 'A', agency: 'AG_A1', tier: 'CANDIDATE', firstName: 'Konrad', lastName: `Termin${label.slice(-3)}`,
  extra: { nationality: 'Testland', dateOfBirth: new Date('1988-04-05T00:00:00Z'), applicationData: JSON.stringify({ ...ADDRESS, ...EMERGENCY }) } });
const APT_COLS = `id, "tenantId", type, "typeDetail", "startsAt", "localDate", "localTime", location, notes, "responsibleUserId", status, "reminderAt",
  "reminderVersion", "reminderDispatchedVersion", "createdById", "createdAt", "cancelledAt", "cancelReason", "applicantId"`;

const T_CONV = at('2028-07-04T07:00:00Z'); // Tue 09:00 CEST
secTest('P6-APT-CONVERSION-01', { area: 'appointments', sec: ['TW-020', 'BD-35', 'REV-054'], title: 'candidate → employee: every appointment keeps its identity, date, time, type, status, responsible user, notes, reminder state and history, moves to the employee in the same transaction and is reminded with the employee link' }, async () => {
  await seed();
  const cand = await candidate('P6A_CONV');
  const R = await staff('P6A_R_CONV');
  const hr = await HR();
  const open = await mk({ ownerType: 'APPLICANT', ownerId: cand, date: '2028-07-05', time: '09:00', responsibleUserId: R, reminderDate: '2028-07-04', reminderTime: '09:00' });
  const gone = await mk({ ownerType: 'APPLICANT', ownerId: cand, type: 'EMBASSY', date: '2028-07-06', time: '09:00' });
  assertOk(await cancel(gone.id, { reason: 'synthetic: embassy closed' }), 'cancel one');
  const before = await q(`SELECT ${APT_COLS} FROM appointments WHERE id = ANY($1::text[]) ORDER BY id`, [[open.id, gone.id]]);
  const histBefore = { open: await events(open.id), gone: await events(gone.id) };
  const conv = await api('POST', `/applicants/${cand}/convert`, { token: hr, body: CONVERT_BODY });
  assertOk(conv, 'convert');
  const emp = (await one(`SELECT "convertedToEmployeeId" AS id FROM applicants WHERE id = $1`, [cand])).id;
  need(emp, 'the conversion produced an employee');
  const after1 = await q(`SELECT ${APT_COLS} FROM appointments WHERE id = ANY($1::text[]) ORDER BY id`, [[open.id, gone.id]]);
  violation('PRESERVED', JSON.stringify(after1) === JSON.stringify(before), 'identity, schedule, type, status, responsible user, notes, reminder state, tenant and provenance are unchanged', {});
  const owners = await q(`SELECT "ownerType", "employeeId", "applicantId", "convertedAt" FROM appointments WHERE id = ANY($1::text[])`, [[open.id, gone.id]]);
  violation('MOVED', owners.every((o) => o.ownerType === 'EMPLOYEE' && o.employeeId === emp && o.applicantId === cand && o.convertedAt), 'both moved to the employee, applicant kept as provenance', { owners });
  const n = (await one(`SELECT count(*)::int AS n FROM appointments WHERE "applicantId" = $1`, [cand])).n;
  violation('NO_DUPLICATES', n === 2, 'no appointment was duplicated');
  for (const [id, hb] of [[open.id, histBefore.open], [gone.id, histBefore.gone]]) {
    const ev = await events(id);
    violation('HISTORY_KEPT', JSON.stringify(ev.slice(0, hb.length)) === JSON.stringify(hb) && ev.length === hb.length + 1 && ev[hb.length].action === 'CONVERTED'
      && ev[hb.length].details?.employeeId === emp && ev[hb.length].actorId === ids.U_A_HR, 'the history is kept and one CONVERTED entry appended', { ev: ev.map((x) => x.action) });
  }
  const audit = await one(`SELECT changes FROM audit_logs WHERE action = 'CONVERT_TO_EMPLOYEE' AND "entityId" = $1`, [cand]);
  const ch = typeof audit?.changes === 'string' ? JSON.parse(audit.changes) : audit?.changes;
  violation('AUDITED', ch?.appointmentsConverted === 2, 'the conversion audit counts the appointments', { ch });
  const view = payloadOf(await api('GET', `/appointments/person?ownerType=EMPLOYEE&ownerId=${emp}`, { token: hr }));
  violation('EMPLOYEE_VIEW', [open.id, gone.id].every((id) => (view.appointments ?? []).some((x) => x.id === id && x.convertedAt)), 'listed on the employee profile, marked as from the candidate stage');
  const stale = await patch(open.id, { version: 1, time: '10:00', date: '2028-07-05' });
  violation('STALE_AFTER_CONVERSION', stale.status === 409, `an edit based on the pre-conversion version is refused, got ${stale.status}`);
  await scan(T_CONV);
  const ia = await inApp(open.id);
  violation('REMINDED_AS_EMPLOYEE', ia.length === 1 && ia[0].relatedEntity === 'EMPLOYEE' && ia[0].relatedEntityId === emp && ia[0].userId === R,
    'the reminder is delivered once, linked to the employee', { ia: ia.map((x) => [x.relatedEntity, x.relatedEntityId]) });
  assertOk(await cancel(open.id), 'cleanup');
});

secTest('P6-APT-CONVERSION-02', { area: 'appointments', sec: ['TW-020', 'BD-35', 'REV-054'], title: 'a failed conversion leaves every appointment untouched; an appointment of another tenant refuses the conversion (nothing moves across tenants); after the fault is gone the conversion completes' }, async () => {
  await seed();
  const hr = await HR();
  const cand = await candidate('P6A_CRB');
  const a = await mk({ ownerType: 'APPLICANT', ownerId: cand, date: '2028-08-01', time: '09:00' });
  const snap = () => q(`SELECT ${APT_COLS}, "ownerType", "employeeId", "convertedAt", version FROM appointments WHERE "applicantId" = $1 ORDER BY id`, [cand]);
  const before = await snap();
  const evBefore = await events(a.id);
  const fn = `p6a_conv_fail_${p2id('P6A_FN').replace(/[^a-z0-9]/gi, '').slice(0, 20).toLowerCase()}`;
  await q(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action = 'CONVERT_TO_EMPLOYEE' AND NEW."entityId" = '${cand}' THEN RAISE EXCEPTION 'p6a injected failure'; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER ${fn}_t BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  let r;
  try {
    r = await api('POST', `/applicants/${cand}/convert`, { token: hr, body: CONVERT_BODY, app5xxCode: 'GENERIC.UNEXPECTED' });
  } finally {
    await q(`DROP TRIGGER IF EXISTS ${fn}_t ON audit_logs`);
    await q(`DROP FUNCTION IF EXISTS ${fn}()`);
  }
  violation('FAILURE_REPORTED', r.status >= 500, `injected failure answered HTTP ${r.status}`);
  violation('ROLLED_BACK', JSON.stringify(await snap()) === JSON.stringify(before) && JSON.stringify(await events(a.id)) === JSON.stringify(evBefore),
    'the appointments and their history are untouched by the failed conversion');
  // An appointment stamped with another tenant (inconsistent data): the conversion is refused.
  await q(`UPDATE appointments SET "tenantId" = $2 WHERE id = $1`, [a.id, ids.T_B]);
  const refused = await api('POST', `/applicants/${cand}/convert`, { token: hr, body: CONVERT_BODY });
  violation('CROSS_TENANT_REFUSED', refused.status === 409 && codeOf(refused) === 'APPOINTMENT.CONVERSION_TENANT_CONFLICT', `refused, got ${refused.status} ${codeOf(refused)}`);
  const cur = await one(`SELECT "deletedAt", "convertedToEmployeeId" FROM applicants WHERE id = $1`, [cand]);
  violation('NOTHING_CONVERTED', !cur.deletedAt && !cur.convertedToEmployeeId && (await row(a.id)).ownerType === 'APPLICANT' && (await row(a.id)).tenantId === ids.T_B,
    'no employee, the candidate and the appointment are unchanged');
  await q(`UPDATE appointments SET "tenantId" = $2 WHERE id = $1`, [a.id, ids.T_A]);
  assertOk(await api('POST', `/applicants/${cand}/convert`, { token: hr, body: CONVERT_BODY }), 'conversion once the data is consistent');
  const done = await row(a.id);
  violation('RECOVERS', done.ownerType === 'EMPLOYEE' && done.employeeId && done.applicantId === cand, 'the appointment follows the person');
  assertOk(await cancel(a.id), 'cleanup');
});

// ── visa compatibility ──────────────────────────────────────────────────────
secTest('P6-APT-VISA-01', { area: 'appointments', sec: ['TW-020', 'BD-35'], title: 'Visa.appointmentDate is preserved: creating, rescheduling and cancelling visa-type appointments never writes it; the profile shows it read-only, identified as from the visa record' }, async () => {
  await seed();
  const visaId = p2id('P6A_VISA');
  await q(`INSERT INTO visas (id, "entityType", "entityId", "visaType", status, "applicationDate", "appointmentDate", embassy, "createdAt", "updatedAt", "tenantId")
           VALUES ($1, 'EMPLOYEE'::"EntityType", $2, 'P6A work visa', 'PENDING'::"VisaStatus", '2028-01-02T00:00:00Z', '2028-09-15T08:30:00Z', 'P6A Synthetic Embassy', now(), now(), $3)
           ON CONFLICT (id) DO NOTHING`, [visaId, P.E_A, ids.T_A]);
  const visa = () => one(`SELECT "appointmentDate", "updatedAt", status, embassy FROM visas WHERE id = $1`, [visaId]);
  const before = await visa();
  const a = await mk({ type: 'VISA_APPOINTMENT', date: '2028-09-15', time: '10:30' });
  assertOk(await patch(a.id, { version: 1, date: '2028-09-16', time: '10:30' }), 'reschedule');
  assertOk(await cancel(a.id), 'cancel');
  const after1 = await visa();
  violation('VISA_UNCHANGED', JSON.stringify(after1) === JSON.stringify(before), 'the visa row (appointmentDate, updatedAt) is never written', { before, after1 });
  const view = payloadOf(await api('GET', `/appointments/person?ownerType=EMPLOYEE&ownerId=${P.E_A}`, { token: await HR() }));
  const v = (view.visaAppointments ?? []).find((x) => x.visaId === visaId);
  violation('VISA_SHOWN_READONLY', !!v && v.source === 'VISA' && new Date(v.appointmentDate).toISOString() === '2028-09-15T08:30:00.000Z' && !(view.appointments ?? []).some((x) => x.id === visaId),
    'the visa date is shown as a separate read-only entry from the visa record', { v });
  const foreign = await api('GET', `/appointments/person?ownerType=EMPLOYEE&ownerId=${P.E_A}`, { token: await BHR() });
  violation('VISA_NOT_FOREIGN', foreign.status === 404, 'a foreign tenant sees no visa entry either');
});
