// Phase 4 negative controls (mutation checks for the security suite).
//
// For each control, one approved gate is deliberately broken in a DISPOSABLE
// COPY of the compiled backend (Phase 7A, E5 — lib/disposable-dist.mjs): the
// authoritative release artifact backend/dist is never written. A fresh
// fixture is built, the real server is started on the mutated copy, and the
// test files that guard the gate are run. A control is CAUGHT when at least
// one of its declared guarding tests fails on ASSERTION evidence (or a
// declared constraint). Each copy is disposed after success, failure, timeout
// and interruption (signal handlers); the authoritative dist is tree-hashed
// before and after every control and at the end, and any change fails the
// run. Per control the report records the copy's base hash and the original /
// mutated SHA-256 of every mutated file. A final run of all guarding files on
// the authoritative (never-mutated) build must be fully green.
//
// Local only: the fixture is the disposable loopback PostgreSQL instance of
// the security suite. Nothing here touches source files, a shared database or
// production. Usage (from backend/):
//   env -i PATH="$PATH" HOME=/root node test/security/negative-controls.mjs [--only=NC-01,NC-05] [--out=<file>]
import { spawnSync } from 'node:child_process';
import { join, relative, sep } from 'node:path';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { BACKEND_DIR, SECURITY_DIR, WORK_DIR, ensureDirs } from './lib/paths.mjs';
import { assertCleanShellEnvironment, assertSafeChildEnv, scrubPgEnvironment } from './lib/safety.mjs';
import { CHILD_HOME, EGRESS_LOG, GUARD, startServer, stopAllServers } from './lib/server.mjs';
import { acquireLock } from './lib/lock.mjs';
import { stopInstance } from './lib/pg-instance.mjs';
import { runNodeTests } from './lib/run-node-tests.mjs';
import { classifyControl } from './lib/mutation-evidence.mjs';
import { disposeAll, sha256File, treeHash, withDisposableDist } from './lib/disposable-dist.mjs';

const PORT = 39125;

/** Each mutation: compiled file, exact text (must occur exactly `count` times), replacement. */
export const CONTROLS = [
  {
    id: 'NC-01', priority: 'required-document enforcement',
    gate: 'resolver reports a stage complete only when every mandatory document is SATISFIED (BD-20 / BD-31)',
    mutation: 'resolver always reports complete = true',
    edits: [{ file: 'documents/required-documents.resolver.js', find: 'complete: satisfied === requirements.length', replace: 'complete: true' }],
    files: ['44-phase4-required-documents.test.mjs', '45-phase4-transitions.test.mjs'],
    expect: ['P4-TRANSITION-DOCS-GATE-01', 'P4-TRANSITION-JOBTYPE-GATE-01', 'P4-BOARD-COMPLETE-RULES-01'],
  },
  {
    id: 'NC-02', priority: 'approval-required stage without approvers',
    gate: 'a stage requiring approval with no eligible approver cannot be completed (BD-31)',
    mutation: 'eligible-approver check disabled',
    edits: [{ file: 'pipeline/pipeline.service.js', find: 'if (eligible.size === 0) {', replace: 'if (false) {' }],
    files: ['45-phase4-transitions.test.mjs'],
    expect: ['P4-TRANSITION-FOREIGN-APPROVER-01', 'P4-BOARD-COMPLETE-RULES-01'],
  },
  {
    id: 'NC-03A', priority: 'private-note visibility',
    gate: 'private profile notes are readable only by the author and note administrators of the owning tenant (BD-30 / BD-32)',
    mutation: 'privacy predicate and privacy where-fragments removed (profile-note API)',
    edits: [
      { file: 'profile-notes/note-access.policy.js', find: 'if (!n.isPrivate)', replace: 'if (true)' },
      { file: 'profile-notes/note-access.policy.js', find: '{ isPrivate: false },', replace: '{},', count: 2 },
    ],
    files: ['42-phase4-unified-notes.test.mjs', '43-phase4-conversion.test.mjs'],
    expect: ['P4-NOTE-PROFILE-PRIVATE-01', 'P4-CONVERT-NOTES-01'],
  },
  {
    id: 'NC-03B', priority: 'private-note visibility',
    gate: 'the board latest-3 / View All reader applies privacy before the limit (BD-30)',
    mutation: 'privacy clauses removed from the unified notes reader SQL',
    edits: [
      { file: 'profile-notes/unified-notes.reader.js', find: 'pn."isPrivate" = false OR', replace: 'true OR' },
      { file: 'profile-notes/unified-notes.reader.js', find: 'sn."isPrivate" = false', replace: 'true' },
    ],
    files: ['42-phase4-unified-notes.test.mjs'],
    expect: ['P4-NOTE-BOARD-LATEST3-01', 'P4-NOTE-VIEWALL-01'],
  },
  {
    id: 'NC-04', priority: 'note preservation during conversion',
    gate: 'candidate notes move to the employee inside the conversion transaction (BD-33)',
    mutation: 'note re-ownership statement matches no row',
    edits: [{ file: 'applicants/applicants.service.js', find: `WHERE "ownerType" IN ('APPLICANT'::"ProfileNoteOwner", 'CANDIDATE'::"ProfileNoteOwner")`, replace: `WHERE false AND "ownerType" IN ('APPLICANT'::"ProfileNoteOwner", 'CANDIDATE'::"ProfileNoteOwner")` }],
    files: ['43-phase4-conversion.test.mjs'],
    expect: ['P4-CONVERT-NOTES-01'],
  },
  {
    id: 'NC-05', priority: 'conversion rollback',
    gate: 'candidate-to-employee conversion runs in one transaction (REV-054)',
    mutation: 'conversion statements run on the non-transactional client (each statement autocommits)',
    edits: [{ file: 'applicants/applicants.service.js', find: 'await this.legacyPrisma.$transaction(async (tx) => {', replace: 'await ((fn) => fn(this.legacyPrisma))(async (tx) => {' }],
    files: ['43-phase4-conversion.test.mjs'],
    expect: ['P4-CONVERT-ROLLBACK-01'],
  },
  {
    id: 'NC-06A', priority: 'tenant-wide payroll lock',
    gate: 'a tenant-wide lock (employeeId NULL) blocks every employee of that tenant (BD-41-B)',
    mutation: 'tenant-wide clause removed from the lock lookups',
    edits: [
      { file: 'attendance/payroll-lock.enforcement.js', find: '[{ employeeId: null, tenantId: ownerTenantId }]', replace: '[]' },
      { file: 'attendance/attendance.service.js', find: '[{ employeeId: null, tenantId: owner }]', replace: '[]' },
    ],
    files: ['41-phase4-tenant-payroll-lock.test.mjs'],
    expect: ['P4-TLOCK-BLOCKS-ALL-01'],
  },
  {
    id: 'NC-06B', priority: 'tenant-wide payroll lock isolation',
    gate: 'a tenant-wide lock of one tenant never blocks another tenant (BD-41-B / SEC-35)',
    mutation: 'tenant restriction dropped from the tenant-wide clause',
    edits: [
      { file: 'attendance/payroll-lock.enforcement.js', find: '[{ employeeId: null, tenantId: ownerTenantId }]', replace: '[{ employeeId: null }]' },
      { file: 'attendance/attendance.service.js', find: '[{ employeeId: null, tenantId: owner }]', replace: '[{ employeeId: null }]' },
    ],
    files: ['41-phase4-tenant-payroll-lock.test.mjs'],
    expect: ['P4-TLOCK-ISOLATION-01'],
  },
  {
    id: 'NC-07', priority: 'original contract document preservation',
    gate: 'ending a contract with a termination document never replaces the original contract document (TW-006)',
    mutation: 'termination upload also overwrites contract.documentId',
    edits: [{ file: 'contracts/contracts.service.js', find: 'data.terminationDocumentId = doc.id;', replace: '{ data.terminationDocumentId = doc.id; data.documentId = doc.id; }' }],
    files: ['40-phase4-contract-termination-link.test.mjs'],
    expect: ['P4-TERM-LINK-01'],
    // Phase 7A (NC-07): the overwrite is refused by the migration's CHECK
    // constraint (termination document <> contract document) — the second,
    // independent line of defence, proven on its own by the database test
    // P7A-NC07-DB-CHECK-01. Until Phase 7A that rejection surfaced as an
    // unexplained HTTP 500 (INFRA, never accepted as a catch). The service now
    // translates it into a controlled 409 CONTRACT.TERMINATION_DOCUMENT_CONFLICT,
    // so the guarding test fails on its assertion; the runner additionally
    // requires that exact controlled response. NC-07B removes the contract
    // link instead (allowed by the CHECK) to reach the application assertions.
    evidenceLayer: 'DATABASE_CONSTRAINT_TRANSLATED_BY_APPLICATION',
    responseEvidence: { testId: 'P4-TERM-LINK-01', status: 409, code: 'CONTRACT.TERMINATION_DOCUMENT_CONFLICT' },
    databaseEvidence: { testId: 'P7A-NC07-DB-CHECK-01', constraint: 'employment_contracts_termination_not_contract_doc_chk', sqlstate: '23514', note: 'recorded by the full security suite, independent of this mutation' },
  },
  {
    id: 'NC-07B', priority: 'original contract document preservation',
    gate: 'ending a contract never clears the original contract document link (TW-006)',
    mutation: 'termination upload clears contract.documentId (allowed by the CHECK constraint)',
    edits: [{ file: 'contracts/contracts.service.js', find: 'data.terminationDocumentId = doc.id;', replace: '{ data.terminationDocumentId = doc.id; data.documentId = null; }' }],
    files: ['40-phase4-contract-termination-link.test.mjs'],
    expect: ['P4-TERM-LINK-01'],
  },
  // ── Phase 5: notification engine ───────────────────────────────────────
  {
    id: 'NC-08', priority: 'durable notification dedup',
    gate: 'one reminder per document, interval and recipient: the in-app row is created only when the ledger key was claimed (TW-021 / BD-37)',
    mutation: 'the reminder is created even when the ledger key already existed',
    edits: [{ file: 'notifications/notifications.service.js', find: 'if (!claimed.length)\n                return false;', replace: 'if (false)\n                return false;' }],
    files: ['47-phase5-notifications.test.mjs'],
    expect: ['P5-DEDUP-CONCURRENT-01', 'P5-EXPIRY-INTERVALS-01'],
  },
  {
    id: 'NC-09', priority: 'weekend deferral',
    gate: 'scheduled / expiry / informational e-mail due on Saturday or Sunday waits for Monday 08:00 Europe/Bratislava (BD-36)',
    mutation: 'no event class is weekend-deferrable',
    edits: [{ file: 'notifications/delivery-policy.js', find: "return cls === 'SCHEDULED' || cls === 'EXPIRY' || cls === 'INFORMATIONAL';", replace: 'return false;' }],
    files: ['47-phase5-notifications.test.mjs'],
    expect: ['P5-POLICY-CLASSES-01', 'P5-OUTBOX-CLASSIFY-01', 'P5-OUTBOX-WEEKEND-01'],
  },
  {
    id: 'NC-10', priority: 'recipient revalidation at delivery',
    gate: 'a queued e-mail is re-checked (membership, permission, preference, address, subject tenant, document) right before delivery (TW-021)',
    mutation: 'the worker treats every queued row as still valid',
    edits: [{ file: 'notifications/notification-email-worker.service.js', find: 'const v = await notifications.revalidateOutboxDelivery({ ...row, eventClass: cls });', replace: 'const v = { ok: true };' }],
    files: ['47-phase5-notifications.test.mjs'],
    expect: ['P5-OUTBOX-REVALIDATE-01'],
  },
  {
    id: 'NC-11', priority: 'transport acceptance',
    gate: 'an outbox row becomes SENT only when the transport accepted the message (TW-021)',
    mutation: 'a rejected send is recorded as SENT',
    // Phase 6 added a second `accepted === false` check (the digest path, one indentation level deeper);
    // the anchor names the per-message path by its line start so it stays unique.
    edits: [{ file: 'notifications/notification-email-worker.service.js', find: '\n                    if (accepted === false)\n', replace: '\n                    if (false)\n' }],
    files: ['47-phase5-notifications.test.mjs'],
    expect: ['P5-OUTBOX-TRANSPORT-01'],
  },
  {
    id: 'NC-12', priority: 'preferences fail closed',
    gate: 'an unreadable preference is never permission to deliver (TW-021)',
    mutation: 'a preference read error means "deliver"',
    edits: [{ file: 'notifications/notifications.service.js', find: 'not delivering: ${e?.message}`);\n            return false;', replace: 'not delivering: ${e?.message}`);\n            return true;' }],
    files: ['47-phase5-notifications.test.mjs'],
    expect: ['P5-PREF-FAIL-CLOSED-01'],
  },
  {
    id: 'NC-13', priority: 'per-document mute',
    gate: 'a muted document produces no expiry reminder (TW-023 / BD-38)',
    mutation: 'the expiry scan ignores the mute (its query filter and the shared reminder-subject rule)',
    // Phase 6 (REV-070) added a second, independent mute guard: the shared documentReminderSubject rule
    // that the scan applies to every document it reads. Removing only the query filter is therefore
    // masked; both are disabled so the scan can emit for a muted document.
    edits: [
      { file: 'notifications/notifications.service.js', find: '                    notificationsMutedAt: null,\n', replace: '' },
      { file: 'notifications/document-reminder-eligibility.js', find: '    if (doc.notificationsMutedAt)\n', replace: '    if (false)\n' },
    ],
    files: ['47-phase5-notifications.test.mjs'],
    expect: ['P5-MUTE-01'],
  },
  {
    id: 'NC-14', priority: 'global configuration authority',
    gate: 'only an authorized PlatformAdmin changes a global job category (BD-48)',
    mutation: 'PATCH /settings/job-types/:id loses its platform gate',
    edits: [{ file: 'settings/settings.controller.js', find: "(0, common_1.Patch)('job-types/:id'),\n    (0, tenant_authority_1.PlatformOnly)('OPERATOR'),", replace: "(0, common_1.Patch)('job-types/:id')," }],
    files: ['47-phase5-notifications.test.mjs'],
    expect: ['P5-BD48-GLOBAL-CONFIG-01'],
  },
  {
    id: 'NC-15', priority: 'digest completeness beyond 5,000 documents',
    gate: 'the digest reads every alert document in cursor batches (REV-059)',
    mutation: 'the digest stops after its first batch',
    // The guarding test drives runOnce (the Send Me / Send All path); Phase 6 renamed its batch variable
    // from `batch` to `docs`. The mutation is unchanged: the loop stops after its first batch.
    edits: [{ file: 'notifications/document-digest.cron.js', find: 'if (docs.length < DocumentDigestCron_1.SCAN_BATCH)\n                break;', replace: 'break;' }],
    files: ['47-phase5-notifications.test.mjs'],
    expect: ['P5-DIGEST-5000-01'],
  },
  // ── Phase 6: notification reliability, document types, reminders, appointments, bulk finance ──
  {
    id: 'NC-16', priority: 'mixed digest event preferences',
    gate: 'every digest row is filtered on the recipient\'s e-mail preference for ITS event (REV-066)',
    mutation: 'a "no" preference for an event no longer excludes its rows',
    edits: [{ file: 'notifications/document-digest.cron.js', find: "if (pref === 'NO') {\n                    counters.skippedPreference += 1;\n                    continue;\n                }", replace: "if (pref === 'NO') {\n                    counters.skippedPreference += 1;\n                }" }],
    files: ['48-phase6-notification-reliability.test.mjs'],
    expect: ['P6-DIGEST-PREF-EVENT-01'],
  },
  {
    id: 'NC-17', priority: 'e-mail reminder deduplication',
    gate: 'one EMAIL ledger key per (tenant, recipient, document, lifecycle, event, interval): a sent reminder is not sent again (REV-067)',
    mutation: 'the digest claims a fresh, never-conflicting ledger key every run',
    edits: [{ file: 'notifications/document-digest.cron.js', find: "SELECT gen_random_uuid()::text, tenant, recipient, doc, lifecycle, event, ivl, 'EMAIL' FROM fresh", replace: "SELECT gen_random_uuid()::text, tenant, recipient, doc, lifecycle, event, ivl + 1 + floor(random() * 1000000)::int, 'EMAIL' FROM fresh" }],
    files: ['48-phase6-notification-reliability.test.mjs'],
    expect: ['P6-DIGEST-NO-REPEAT-01'],
  },
  {
    id: 'NC-18', priority: 'lost deferred work',
    gate: 'a deferred (weekend) digest run is never consumed before it becomes eligible on Monday 08:00 Europe/Bratislava (REV-068 / BD-36)',
    mutation: 'a run is claimed whatever its eligibility time',
    edits: [{ file: 'notifications/document-digest.cron.js', find: "WHERE \"status\" = 'PENDING' AND \"eligibleAt\" <= $1\n            ORDER BY", replace: "WHERE \"status\" = 'PENDING' AND $1::timestamp IS NOT NULL\n            ORDER BY" }],
    files: ['48-phase6-notification-reliability.test.mjs'],
    expect: ['P6-DIGEST-MONDAY-EARLY-01', 'P6-DIGEST-WEEKEND-INTERVALS-01', 'P6-DIGEST-CALENDAR-01'],
  },
  {
    id: 'NC-19', priority: 'duplicate digest execution',
    gate: 'only the worker holding the run\'s current claim token writes to it; a recovered (stale) worker is refused (REV-068 / R-4)',
    mutation: 'the run lock no longer checks the claim token',
    edits: [{ file: 'notifications/document-digest.cron.js', find: "WHERE id = $1 AND \"claimToken\" = $2 AND \"status\" = 'RUNNING' FOR UPDATE`", replace: "WHERE id = $1 AND $2::text IS NOT NULL FOR UPDATE`" }],
    files: ['48-phase6-notification-reliability.test.mjs'],
    expect: ['P6-DIGEST-CRASH-RESUME-01'],
  },
  {
    id: 'NC-20', priority: 'incorrect document ownership',
    gate: 'a reminder follows the authoritative owner tenant; a document stamped with another tenant reminds nobody (REV-070)',
    mutation: 'the document\'s own tenant stamp wins over its owner',
    edits: [{ file: 'notifications/document-reminder-eligibility.js', find: 'const tenantId = documentOwnerTenant(doc.tenantId ?? null, owner);', replace: 'const tenantId = doc.tenantId ?? documentOwnerTenant(doc.tenantId ?? null, owner);' }],
    files: ['48-phase6-notification-reliability.test.mjs'],
    // The digest re-check before delivery relies on this rule alone. The
    // in-app scanner derives its audience tenant from the owner and compares
    // it with the subject tenant twice (before the claim and inside the
    // creating transaction), so a stamp that "wins" there reminds nobody —
    // P6-INAPP-OWNERSHIP-01 rightly still passes under this mutation. NC-30
    // guards the in-app path through the stamp/owner conflict rule.
    expect: ['P6-DIGEST-REVALIDATE-01'],
  },
  {
    id: 'NC-30', priority: 'incorrect document ownership (in-app scanner)',
    gate: 'a document whose tenant stamp conflicts with its owner reminds nobody in-app (REV-070)',
    mutation: 'the document-stamp / owner-tenant conflict check is skipped (the owner tenant wins silently)',
    edits: [{ file: 'notifications/document-reminder-eligibility.js', find: 'if (docTenant && docTenant !== ownerTenant)', replace: 'if (false)' }],
    files: ['48-phase6-notification-reliability.test.mjs'],
    expect: ['P6-INAPP-OWNERSHIP-01'],
  },
  {
    id: 'NC-21', priority: 'platform privilege revocation',
    gate: 'a removed or downgraded PlatformAdmin is refused inside the write transaction (REV-071)',
    mutation: 'the in-transaction platform level re-check always passes',
    edits: [{ file: 'auth/actor-revalidation.js', find: 'if (!pa[0] || !(0, tenant_authority_1.platformLevelAtLeast)(pa[0].level, need)) {', replace: 'if (false) {' }],
    files: ['48-phase6-notification-reliability.test.mjs'],
    expect: ['P6-PLATFORM-REMOVED-01', 'P6-PLATFORM-DOWNGRADE-01'],
  },
  {
    id: 'NC-22', priority: 'stable document-type identity',
    gate: 'a job category requirement configured by documentTypeId survives renaming the document type (TW-005 / P6-DOCUMENT-TYPE-SCHEMA)',
    mutation: 'the resolver ignores the stored id references and falls back to names',
    edits: [{ file: 'documents/required-documents.resolver.js', find: 'else if (jtRefs.has(jt.id))\n                addByRefs(m, jtRefs.get(jt.id), src);', replace: 'else if (false)\n                addByRefs(m, jtRefs.get(jt.id), src);' }],
    files: ['49-phase6-document-type-refs.test.mjs'],
    expect: ['P6-DTREF-RENAME-01'],
  },
  {
    id: 'NC-23', priority: 'reminder privacy',
    gate: 'a reminder of a private note can be assigned only to a user who may read the note (TW-019 / BD-34)',
    mutation: 'the assignee\'s note access is no longer checked',
    edits: [{ file: 'profile-notes/note-reminder-eligibility.js', find: "if (!(0, note_access_policy_1.mayReadNote)({ ...note, tenantId }, userId, admin))\n        return { ok: false, reason: 'ASSIGNEE_NO_NOTE_ACCESS' };", replace: "if (false)\n        return { ok: false, reason: 'ASSIGNEE_NO_NOTE_ACCESS' };" }],
    files: ['50-phase6-note-reminders.test.mjs'],
    expect: ['P6-REM-PRIVATE-01'],
  },
  {
    id: 'NC-24', priority: 'appointment tenant isolation',
    gate: 'an appointment is visible and changeable only within the authorized scope of its person (TW-020 / BD-35)',
    mutation: 'the person scope check of an existing appointment is skipped',
    edits: [{ file: 'appointments/appointments.service.js', find: 'const tenant = await this.personTenant(caller, a.ownerType, AppointmentsService_1.ownerIdOf(a), db, lock, notFound);\n        if (!tenant || tenant !== a.tenantId)\n            throw notFound();', replace: 'const tenant = a.tenantId;' }],
    files: ['51-phase6-appointments.test.mjs'],
    expect: ['P6-APT-FOREIGN-01'],
  },
  {
    id: 'NC-25', priority: 'bulk-finance authorization',
    gate: 'bulk financial transactions need the independent finance:bulk-create permission; finance:create is not bulk authority (BD-42)',
    mutation: 'the bulk permission is the ordinary finance:create',
    edits: [{ file: 'finance/bulk-financial.service.js', find: "exports.BULK_FINANCE_PERMISSION = 'finance:bulk-create';", replace: "exports.BULK_FINANCE_PERMISSION = 'finance:create';" }],
    files: ['52-phase6-bulk-finance.test.mjs'],
    expect: ['P6-BULK-PERMISSION-01'],
  },
  {
    id: 'NC-26', priority: 'bulk-finance atomicity',
    gate: 'the aggregate batch audit is written in the batch transaction: an audit failure leaves no batch and no record (BD-40 atomicity, BD-42 audit; authorization §8 E6, E9)',
    mutation: 'the aggregate audit is written best-effort outside the transaction',
    edits: [{ file: 'finance/bulk-financial.service.js', find: 'await tx.auditLog.create({', replace: 'await (async (d) => { try { await this.prisma.auditLog.create(d); } catch { /* best effort */ } })({' }],
    files: ['52-phase6-bulk-finance.test.mjs'],
    expect: ['P6-BULK-AUDIT-FAIL-01'],
  },
  {
    id: 'NC-27', priority: 'financial idempotency',
    gate: 'one committed batch per (actor, idempotency key): a retried submission replays it (authorization §8 E7)',
    mutation: 'the stored idempotency key is no longer the client\'s key',
    edits: [{ file: 'finance/bulk-financial.service.js', find: 'idempotencyKey: dto.idempotencyKey, requestHash,', replace: "idempotencyKey: dto.idempotencyKey.slice(0, 80) + '-' + String(batchId).slice(0, 12), requestHash," }],
    files: ['52-phase6-bulk-finance.test.mjs'],
    expect: ['P6-BULK-IDEMPOTENCY-01', 'P6-BULK-IDEMPOTENCY-CONCURRENT-01'],
  },
  {
    id: 'NC-28', priority: 'employee payroll-lock enforcement',
    gate: 'a financial write into a month locked for the employee is refused (BD-41-C)',
    mutation: 'employee-specific locks are not reported',
    edits: [{ file: 'finance/finance-payroll-lock.js', find: "if (locked.length)\n            out.push({ year: m.year, month: m.month, scope: 'EMPLOYEE', employeeIds: locked });", replace: "if (false)\n            out.push({ year: m.year, month: m.month, scope: 'EMPLOYEE', employeeIds: locked });" }],
    files: ['52-phase6-bulk-finance.test.mjs'],
    expect: ['P6-BULK-LOCK-EMPLOYEE-01', 'P6-FIN-LOCK-INDIVIDUAL-01'],
  },
  {
    id: 'NC-29', priority: 'tenant payroll-lock enforcement',
    gate: 'a financial write into a month locked tenant-wide for the employee\'s tenant is refused (BD-41-C / BD-41-B)',
    mutation: 'tenant-wide locks are not reported',
    edits: [{ file: 'finance/finance-payroll-lock.js', find: "if (here.some((r) => !r.employeeId))\n            out.push(", replace: "if (false)\n            out.push(" }],
    files: ['52-phase6-bulk-finance.test.mjs'],
    expect: ['P6-BULK-LOCK-TENANT-01'],
  },
];

const summarize = (res) => {
  const counts = {};
  for (const x of res) counts[x.outcome] = (counts[x.outcome] || 0) + 1;
  const notPassing = res.filter((x) => !['PASS', 'OBSERVED'].includes(x.outcome))
    .map((x) => ({ id: x.id, outcome: x.outcome, violation: x.violation ?? x.error?.code ?? null, reason: String(x.reason ?? x.error?.message ?? '').slice(0, 240) }));
  return { counts, notPassing };
};

const FIXTURE_BUILD_TIMEOUT_MS = 10 * 60_000;
const NODE_TESTS_TIMEOUT_MS = 20 * 60_000;
const CONTROL_TIMEOUT_MS = 35 * 60_000;

/** Fresh fixture, a server on `mainPath` (a disposable copy, or the authoritative build for the unmutated run), the guarding files. */
async function runFiles(lockToken, files, mainPath, { testsDist = null } = {}) {
  const RESULTS_DIR = join(WORK_DIR, 'results');
  rmSync(RESULTS_DIR, { recursive: true, force: true });
  const b = spawnSync(process.execPath, [join(SECURITY_DIR, 'fixture', 'build.mjs')], {
    cwd: BACKEND_DIR, stdio: ['ignore', 'pipe', 'pipe'], timeout: FIXTURE_BUILD_TIMEOUT_MS, killSignal: 'SIGKILL',
    env: assertSafeChildEnv({ PATH: process.env.PATH, HOME: process.env.HOME || CHILD_HOME, SECFIX_LOCK_TOKEN: lockToken }),
  });
  if (b.status !== 0) throw Object.assign(new Error(`fixture build ${b.error?.code === 'ETIMEDOUT' ? 'timed out' : `exit ${b.status} signal ${b.signal} ${b.error?.code ?? ''}`}: ${String(b.stdout).slice(-1500)} ${String(b.stderr).slice(-800)}`), { code: 'FIXTURE_FAILED' });
  const srv = await startServer({ port: PORT, mainPath, logName: 'nc-server.log' });
  let r;
  try {
    r = await runNodeTests({
      files: files.map((f) => join('test/security/tests', f)), cwd: BACKEND_DIR,
      // The tests that load compiled services in-process (notification scans,
      // report composition, DR scripts) must run the SAME build as the server:
      // the mutated copy. Without this they silently exercised the
      // authoritative build and could never catch a mutation.
      env: assertSafeChildEnv({ PATH: process.env.PATH, HOME: CHILD_HOME, TZ: 'UTC', LANG: 'C.UTF-8', NODE_OPTIONS: `--require ${GUARD}`, SECFIX_EGRESS_LOG: EGRESS_LOG, SECFIX_PORT: String(PORT), SECFIX_EGRESS_ROLE: 'tests',
        ...(testsDist ? { SECFIX_DIST_DIR: testsDist } : {}) }),
      timeoutMs: NODE_TESTS_TIMEOUT_MS,
    });
  } finally { await srv.stop(); }
  const res = [];
  try {
    for (const f of readdirSync(RESULTS_DIR)) for (const l of readFileSync(join(RESULTS_DIR, f), 'utf8').split('\n').filter(Boolean)) res.push(JSON.parse(l));
  } catch { /* no results → reported below */ }
  const loadFailures = (r.stdout + r.stderr).split('\n').filter((l) => /SyntaxError|ERR_MODULE/.test(l)).length;
  return { res, nodeTestExit: r.timedOut ? null : r.status, signal: r.signal ?? (r.timedOut ? 'TIMEOUT' : null), loadFailures, servedFrom: mainPath, testsDistDir: testsDist ?? join(BACKEND_DIR, 'dist') };
}

/** Phase 7A (NC-07): a declared controlled response must be what the guarding test saw (never a 5xx). */
function responseCheck(c, notPassing) {
  if (!c.responseEvidence) return null;
  const e = c.responseEvidence;
  const hit = notPassing.find((x) => x.id === e.testId);
  const observed = !!hit && hit.outcome === 'FAIL' && hit.reason.includes(`HTTP ${e.status}`) && hit.reason.includes(e.code);
  return { testId: e.testId, expectedStatus: e.status, expectedCode: e.code, observed, seen: hit ? `${hit.outcome}: ${hit.reason}` : 'test passed (mutation not exercised)' };
}

const rel = (p) => relative(BACKEND_DIR, p).split(sep).join('/');
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const only = args.only ? new Set(args.only.split(',')) : null;
const out = args.out || join(WORK_DIR, 'negative-controls.json');
const NC_ROOT = join(WORK_DIR, 'nc');
const AUTH_DIST = join(BACKEND_DIR, 'dist');

scrubPgEnvironment(); assertCleanShellEnvironment(); ensureDirs();
const lock = acquireLock('negative controls');
const report = { startedAt: new Date().toISOString(), artifact: null, controls: [], restored: null };
const writeReport = () => { try { mkdirSync(join(out, '..'), { recursive: true }); writeFileSync(out, JSON.stringify(report, null, 2)); } catch (e) { console.error('report write failed', e.message); } };

// Leftover copies of an interrupted earlier run are disposed before anything starts.
rmSync(NC_ROOT, { recursive: true, force: true });
const auth0 = treeHash(AUTH_DIST);
report.artifact = { path: 'dist', treeSha256Before: auth0.hash, files: auth0.files, mainSha256: sha256File(join(AUTH_DIST, 'src', 'main.js')) };

let finalized = false;
async function finalize(reason) {
  if (finalized) return; finalized = true;
  report.finishedAt = new Date().toISOString();
  report.finishReason = reason;
  disposeAll(); rmSync(NC_ROOT, { recursive: true, force: true });
  report.copiesDisposed = !existsSync(NC_ROOT);
  const auth1 = treeHash(AUTH_DIST);
  report.artifact.treeSha256After = auth1.hash;
  report.artifact.unchanged = auth1.hash === auth0.hash;
  if (!report.artifact.unchanged) console.error('AUTHORITATIVE dist CHANGED during the negative-control run');
  writeReport();
  await stopAllServers().catch(() => {});
  try { for (const k of runNodeTests.active) k(); } catch { /* none */ }
  try { stopInstance(); } catch (e) { console.error('stop', e.message); }
  lock.release();
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, async () => { console.error(`\nreceived ${sig}: disposing copies and cleaning up`); await finalize(sig); process.exit(1); });
}

try {
  for (const c of CONTROLS.filter((x) => !only || only.has(x.id))) {
    const t0 = Date.now();
    const { result: run, error, record } = await withDisposableDist(
      { backendDir: BACKEND_DIR, root: join(NC_ROOT, c.id), edits: c.edits, timeoutMs: CONTROL_TIMEOUT_MS, label: c.id },
      (copy) => runFiles(lock.token, c.files, join(copy.dist, 'src', 'main.js'), { testsDist: copy.dist }),
    );
    await stopAllServers().catch(() => {});
    try { for (const k of runNodeTests.active) k(); } catch { /* none */ }
    const artifact = {
      copy: rel(record.root), copyBaseSha256: record.baseHash, mutations: record.mutations ?? [],
      mutationsIntact: record.mutationsIntact ?? false, disposed: record.disposed,
      authoritativeTreeSha256Before: record.authoritativeBefore, authoritativeTreeSha256After: record.authoritativeAfter, authoritativeUnchanged: record.authoritativeUnchanged,
    };
    let entry;
    if (error || !run) {
      // Infrastructure failure (fixture, server start, timeout, mis-applied anchor): never a catch.
      entry = { id: c.id, priority: c.priority, gate: c.gate, mutation: c.mutation, testFiles: c.files, expectedToCatch: c.expect,
        verdict: 'INVALID_RUN', verdictReason: `infrastructure: ${String(error?.message ?? 'no result').slice(0, 400)}`, evidenceLayer: 'INFRA',
        caughtBy: [], caughtHow: [], artifact, seconds: Math.round((Date.now() - t0) / 1000) };
    } else {
      const s = summarize(run.res);
      // Phase 5 (A9): evidence classes — only ASSERTION or a DECLARED
      // EXPECTED_CONSTRAINT catches a mutation; INFRA / SETUP never does, and a
      // load failure or abnormal process exit makes the run INVALID.
      const cls = classifyControl(c, { notPassing: s.notPassing, loadFailures: run.loadFailures, nodeTestExit: run.nodeTestExit, signal: run.signal });
      const response = responseCheck(c, s.notPassing);
      let verdict = cls.verdict; let verdictReason = cls.reason;
      if (verdict === 'CAUGHT' && response && !response.observed) { verdict = 'NOT_CAUGHT'; verdictReason = `the declared controlled response (${response.expectedStatus} ${response.expectedCode}) was not observed`; }
      entry = {
        id: c.id, priority: c.priority, gate: c.gate, mutation: c.mutation, testFiles: c.files,
        expectedToCatch: c.expect, caughtBy: cls.accepted.map((e) => e.id), caughtHow: cls.evidence.map((e) => `${e.id}:${e.outcome}:${e.class}`), evidence: cls.evidence,
        verdict, verdictReason, evidenceLayer: c.evidenceLayer ?? 'APPLICATION_ASSERTION', applicationResponse: response, databaseEvidence: c.databaseEvidence ?? null,
        counts: s.counts, notPassing: s.notPassing, loadFailures: run.loadFailures, servedFrom: rel(run.servedFrom), testsDistDir: rel(run.testsDistDir), artifact, seconds: Math.round((Date.now() - t0) / 1000),
      };
    }
    if (!record.authoritativeUnchanged || !record.disposed) { entry.verdict = 'INVALID_RUN'; entry.verdictReason = `artifact safety: authoritativeUnchanged=${record.authoritativeUnchanged} disposed=${record.disposed}`; }
    report.controls.push(entry);
    console.log(`${entry.verdict.padEnd(10)} ${c.id} (${c.priority}) caughtBy=[${entry.caughtHow.join(', ')}] ${entry.counts ? `counts=${JSON.stringify(entry.counts)}` : entry.verdictReason}`);
    writeReport();
    if (!record.authoritativeUnchanged) throw new Error('authoritative dist changed: run aborted');
  }
  // Unmutated build (the authoritative artifact itself, never edited): every guarding file must be fully green.
  const allFiles = [...new Set(CONTROLS.filter((x) => !only || only.has(x.id)).flatMap((c) => c.files))].sort();
  const run = await runFiles(lock.token, allFiles, join(AUTH_DIST, 'src', 'main.js'));
  const s = summarize(run.res);
  report.restored = { note: 'run on the authoritative, never-mutated dist', testFiles: allFiles, counts: s.counts, notPassing: s.notPassing, loadFailures: run.loadFailures, green: s.notPassing.length === 0 && run.loadFailures === 0 && run.nodeTestExit === 0 };
  console.log(`UNMUTATED  ${report.restored.green ? 'GREEN' : 'NOT GREEN'} ${JSON.stringify(s.counts)}`);
} finally {
  await finalize('end of run');
}
console.log(`authoritative dist ${report.artifact.unchanged ? 'unchanged' : 'CHANGED'} (${report.artifact.treeSha256Before.slice(0, 16)}… → ${report.artifact.treeSha256After.slice(0, 16)}…); copies disposed: ${report.copiesDisposed}`);
const ok = report.controls.every((c) => c.verdict === 'CAUGHT') && report.restored?.green && report.artifact.unchanged && report.copiesDisposed;
process.exit(ok ? 0 : 1);
