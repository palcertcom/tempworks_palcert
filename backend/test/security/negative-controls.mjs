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
import { disposeAll, parseTapOutcomes, sha256File, sourceTreeHash, treeHash, withDisposableDist, withDisposableSource } from './lib/disposable-dist.mjs';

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
    edits: [{ file: 'applicants/applicants.service.js', find: 'stageNotesCarried } = await this.legacyPrisma.$transaction(async (tx) => {', replace: 'stageNotesCarried } = await ((fn) => fn(this.legacyPrisma))(async (tx) => {' }],
    files: ['43-phase4-conversion.test.mjs'],
    expect: ['P4-CONVERT-ROLLBACK-01'],
  },
  {
    id: 'NC-06A', priority: 'tenant-wide payroll lock',
    gate: 'a tenant-wide lock (employeeId NULL) blocks every employee of that tenant (BD-41-B)',
    mutation: 'tenant-wide clause removed from the lock lookups',
    edits: [
      { file: 'attendance/payroll-lock.enforcement.js', find: 'tenants.map((t) => ({ employeeId: null, tenantId: t }))', replace: '[]' },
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
      { file: 'attendance/payroll-lock.enforcement.js', find: 'tenants.map((t) => ({ employeeId: null, tenantId: t }))', replace: '[{ employeeId: null }]' },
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
  // ── Phase 7A-RBAC (E5): authorization §5 E5 negative controls ─────────────
  // Source-mode controls (mode: 'source') mutate the permission core, which
  // runs from source (not dist): a disposable copy of prisma/, scripts/ and
  // src/ (lib/disposable-dist.mjs withDisposableSource), and the guarding
  // node:test file of the COPY on a throwaway PostgreSQL cluster. Assertion
  // evidence only (TAP failureType testCodeFailure + ERR_ASSERTION).
  {
    id: 'NC-45', priority: 'sync restores a revoked grant', mode: 'source',
    gate: 'reconciliation (P4) is read-only: a recorded revocation and an unknown absence are reported, never restored (D-07 / REV-078, A7-5 / A7-6)',
    mutation: 'reconciliation runs read-write and re-grants every missing default',
    edits: [{ file: 'prisma/permissions/permission-core.cjs', find: '    out.grantSetSha256 = await grantSetHash(c);\n    return out;\n  }, { readOnly: true });', replace: '    for (const role of out.roles) for (const n of [...(role.missingDefaults?.unknownHistory ?? []), ...(role.missingDefaults?.recordedRevocation ?? []).map((x) => x.permission)]) await c.query(`INSERT INTO "role_permissions" ("roleId","permissionId") SELECT $1, id FROM "permissions" WHERE name = $2 ON CONFLICT DO NOTHING`, [role.id, n]);\n    out.grantSetSha256 = await grantSetHash(c);\n    return out;\n  }, { readOnly: false });' }],
    files: ['scripts/permissions/tests/permission-safety.test.mjs'], testNamePattern: '^A7-4/5/6/7 ',
    expect: ['A7-4/5/6/7'],
  },
  {
    id: 'NC-31', priority: 'reconciliation deletes a custom grant', mode: 'source',
    gate: 'reconciliation (P4) never removes a recorded custom grant or an extra grant of unknown origin (D-07, A7-4)',
    mutation: 'reconciliation runs read-write and revokes every grant outside the defaults',
    edits: [{ file: 'prisma/permissions/permission-core.cjs', find: '    out.grantSetSha256 = await grantSetHash(c);\n    return out;\n  }, { readOnly: true });', replace: '    for (const role of out.roles) for (const n of [...(role.extraGrants?.unknownOrigin ?? []), ...(role.extraGrants?.recordedCustomGrant ?? []).map((x) => x.permission)]) await c.query(`DELETE FROM "role_permissions" WHERE "roleId" = $1 AND "permissionId" = (SELECT id FROM "permissions" WHERE name = $2)`, [role.id, n]);\n    out.grantSetSha256 = await grantSetHash(c);\n    return out;\n  }, { readOnly: false });' }],
    files: ['scripts/permissions/tests/permission-safety.test.mjs'], testNamePattern: '^A7-4/5/6/7 ',
    expect: ['A7-4/5/6/7'],
  },
  {
    id: 'NC-32', priority: 'permission registration grants access', mode: 'source',
    gate: 'registering a new permission definition (P2) grants it to nobody, System Admin included (A7-1 / A7-2)',
    mutation: 'P2 grants every newly registered permission to System Admin (and the P2 grant-set invariant is disabled)',
    edits: [{ file: 'prisma/permissions/permission-core.cjs', find: 'registered.push(p.name);', replace: 'registered.push(p.name); await c.query(`INSERT INTO "role_permissions" ("roleId","permissionId") SELECT r.id, x.id FROM "roles" r, "permissions" x WHERE r.name = \'System Admin\' AND x.name = $1 ON CONFLICT DO NOTHING`, [p.name]);' }, { file: 'prisma/permissions/permission-core.cjs', find: 'if (before !== after) throw new PermissionRefusal(\'INVARIANT_GRANTS_CHANGED\', { operation: \'P2\' });', replace: 'if (false) throw new PermissionRefusal(\'INVARIANT_GRANTS_CHANGED\', { operation: \'P2\' });' }],
    files: ['scripts/permissions/tests/permission-safety.test.mjs'], testNamePattern: '^A7-1/2/3 ',
    expect: ['A7-1/2/3'],
  },
  {
    id: 'NC-33', priority: 'own-account identity',
    gate: 'own-account routes act on the authenticated identity only; a user id in the body never selects another account (S-1)',
    mutation: 'PATCH /users/preferences targets body.userId (DTO validation bypassed)',
    edits: [
      { file: 'users/users.controller.js', find: '__metadata("design:paramtypes", [String, update_preferences_dto_1.UpdatePreferencesDto])', replace: '__metadata("design:paramtypes", [String, Object])' },
      { file: 'users/users.controller.js', find: 'return this.usersService.updatePreferences(userId, dto, userId);', replace: 'return this.usersService.updatePreferences(dto.userId ?? userId, dto, userId);' },
    ],
    files: ['65-phase7a-rbac-own-account.test.mjs'],
    expect: ['P7AR-S1-IDENTITY-01'],
  },
  {
    id: 'NC-34', priority: 'own-account restricted fields',
    gate: 'role, status, agency (tenant), e-mail and security state cannot be written through own-account routes (S-1)',
    mutation: 'the own-profile routes accept roleId, status, agencyId and email (DTO whitelist bypassed, fields stored)',
    edits: [
      { file: 'users/users.controller.js', find: '__metadata("design:paramtypes", [String, update_profile_dto_1.UpdateProfileDto])', replace: '__metadata("design:paramtypes", [String, Object])', count: 2 },
      { file: 'users/users.service.js', find: 'if (dto.postalCode !== undefined)\n            safeData.postalCode = dto.postalCode;', replace: 'if (dto.postalCode !== undefined)\n            safeData.postalCode = dto.postalCode;\n        for (const k of [\'roleId\', \'status\', \'agencyId\', \'email\']) if (dto[k] !== undefined) safeData[k] = dto[k];' },
    ],
    files: ['65-phase7a-rbac-own-account.test.mjs'],
    expect: ['P7AR-S1-RESTRICTED-FIELDS-01'],
  },
  {
    id: 'NC-35', priority: 'membership management permission',
    gate: 'membership mutations need the dedicated tenants:manage-members (D-01); users:read / users:update is not membership authority',
    mutation: 'the membership routes and their in-transaction requirement use users:read',
    edits: [
      { file: 'tenants/tenant-members.controller.js', find: '(0, require_permission_decorator_1.RequirePermission)(\'tenants:manage-members\'),', replace: '(0, require_permission_decorator_1.RequirePermission)(\'users:read\'),' },
      // REV-082: the requirement is the canonical TENANT_ADMIN_REQUIREMENT (tenant-admin-invariant.ts); the mutation replaces it in the membership service only.
      { file: 'tenants/tenants.service.js', find: 'TenantsService.MEMBERS_REQUIREMENT = tenant_admin_invariant_1.TENANT_ADMIN_REQUIREMENT;', replace: 'TenantsService.MEMBERS_REQUIREMENT = { roles: [\'System Admin\'], permissions: [\'users:read\'] };' },
    ],
    files: ['66-phase7a-rbac-members.test.mjs'],
    expect: ['P7AR-D01-NO-PERMISSION-01'],
  },
  {
    id: 'NC-36', priority: 'last administrator under concurrency',
    gate: 'two concurrent removals cannot leave a tenant without an active administrator: the tenant-membership advisory lock serializes them (D-01)',
    mutation: 'the exclusive tenant-membership lock is a shared lock (no serialization)',
    // REV-082: the lock lives in the canonical module (tenant-admin-invariant.ts), shared by membership and user-account changes.
    edits: [{ file: 'tenants/tenant-admin-invariant.js', find: 'SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))', replace: 'SELECT pg_advisory_xact_lock_shared(hashtextextended(${lockKey}, 0))' }],
    files: ['66-phase7a-rbac-members.test.mjs'],
    expect: ['P7AR-D01-CONCURRENT-01'],
  },
  {
    id: 'NC-37', priority: 'user creation without membership',
    gate: 'a created or bulk-imported user is committed together with its tenant membership, in one transaction (D-03)',
    mutation: 'the membership insert is skipped (the user row still commits)',
    edits: [{ file: 'users/users.service.js', find: 'const membership = await tx.tenantMembership.create({', replace: 'const membership = { id: null }; false && await tx.tenantMembership.create({' }],
    files: ['67-phase7a-rbac-user-creation.test.mjs'],
    expect: ['P7AR-D03-BULK-01', 'P7AR-D03-SINGLE-01'],
  },
  {
    id: 'NC-38', priority: 'PlatformOnly composition',
    gate: 'a PlatformOnly route also requires its declared roles and permissions (REV-081): platform level alone is not enough',
    mutation: 'a satisfied platform level returns before the role and permission check',
    edits: [{ file: 'auth/guards/roles.guard.js', find: 'throw (0, tenant_authority_1.platformOnlyDenied)(platformOnly);\n        }\n        else if', replace: 'throw (0, tenant_authority_1.platformOnlyDenied)(platformOnly);\n            return true;\n        }\n        else if' }],
    files: ['64-phase7a-rbac-authz.test.mjs'],
    expect: ['P7AR-REV081-ROLE-ONLY-01', 'P7AR-REV081-TRUTH-TABLE-01', 'P7AR-REV081-TENANTLESS-PLATFORM-01'],
  },
  {
    id: 'NC-39', priority: 'payroll lock permission',
    gate: 'locking / unlocking payroll needs the explicit-only attendance:lock; attendance:create is not lock authority (R-02)',
    mutation: 'the lock routes and the in-transaction requirement use attendance:create',
    edits: [
      { file: 'attendance/attendance.controller.js', find: '(0, require_permission_decorator_1.RequirePermission)(\'attendance:lock\'),', replace: '(0, require_permission_decorator_1.RequirePermission)(\'attendance:create\'),', count: 2 },
      { file: 'attendance/attendance.service.js', find: 'permissions: [\'attendance:lock\'] } });', replace: 'permissions: [\'attendance:create\'] } });' },
    ],
    files: ['68-phase7a-rbac-attendance-lock.test.mjs'],
    expect: ['P7AR-R02-CREATE-NOT-LOCK-01', 'P7AR-R02-ADMIN-WITHOUT-GRANT-01'],
  },
  {
    id: 'NC-40', priority: 'Finance document access',
    gate: 'Finance has no blanket document access: attendance:read opens attendance proofs only (R-09)',
    mutation: 'the attendance-proof rule applies to every document',
    edits: [{ file: 'documents/document-access.policy.js', find: 'if (READ_ACTIONS.has(action) && entityType === \'ATTENDANCE\' && rule.roles.includes(caps.role)', replace: 'if (READ_ACTIONS.has(action) && rule.roles.includes(caps.role)' }],
    files: ['69-phase7a-rbac-final-matrix.test.mjs'],
    expect: ['P7AR-R09-FINANCE-DOCUMENTS-01'],
  },
  {
    id: 'NC-41', priority: 'agency deletion request',
    gate: 'an agency deletion request records a PENDING request only; it never deletes the candidate (R-10)',
    mutation: 'submitting the request soft-deletes the candidate',
    edits: [{ file: 'applicants/applicants.service.js', find: 'await this.tenantAuditLog.writeInTx(tx, { userId: requestedById, action: \'DELETE_REQUEST_SUBMITTED\',', replace: 'await tx.applicant.update({ where: { id: candidateId }, data: { deletedAt: new Date() } }); await this.tenantAuditLog.writeInTx(tx, { userId: requestedById, action: \'DELETE_REQUEST_SUBMITTED\',' }],
    files: ['69-phase7a-rbac-final-matrix.test.mjs'],
    expect: ['P7AR-R10-SUBMIT-01'],
  },
  {
    id: 'NC-42', priority: 'Read Only automatic reads', mode: 'source',
    gate: 'Read Only holds exactly the reviewed allowlist: a newly registered :read permission is granted to nobody (R-11, A7-3)',
    mutation: 'P2 grants every newly registered :read permission to Read Only (and the P2 grant-set invariant is disabled)',
    edits: [{ file: 'prisma/permissions/permission-core.cjs', find: 'registered.push(p.name);', replace: 'registered.push(p.name); if (p.action === \'read\') await c.query(`INSERT INTO "role_permissions" ("roleId","permissionId") SELECT r.id, x.id FROM "roles" r, "permissions" x WHERE r.name = \'Read Only\' AND x.name = $1 ON CONFLICT DO NOTHING`, [p.name]);' }, { file: 'prisma/permissions/permission-core.cjs', find: 'if (before !== after) throw new PermissionRefusal(\'INVARIANT_GRANTS_CHANGED\', { operation: \'P2\' });', replace: 'if (false) throw new PermissionRefusal(\'INVARIANT_GRANTS_CHANGED\', { operation: \'P2\' });' }],
    files: ['scripts/permissions/tests/permission-safety.test.mjs'], testNamePattern: '^A7-1/2/3 ',
    expect: ['A7-1/2/3'],
  },
  {
    id: 'NC-43', priority: 'deletion-request queue tenant scope',
    gate: 'the deletion-request review queue lists only the session tenant\'s requests (R-10 / BD-05, E4 finding)',
    mutation: 'the session-tenant predicate is dropped from the queue (the pre-fix behaviour with the pilot scope off)',
    edits: [{ file: 'applicants/applicants.service.js', find: 'where.AND = [...(where.AND ?? []), { applicant: sessionPredicate }];', replace: 'void 0;' }],
    files: ['69-phase7a-rbac-final-matrix.test.mjs'],
    expect: ['P7AR-R10-QUEUE-TENANT-01'],
  },
  {
    id: 'NC-44', priority: 'applicant by-id tenant gate',
    gate: 'a by-id applicant route answers 404 for a record of another tenant (BD-05, E3 finding)',
    mutation: 'the ApplicantTenantInterceptor never refuses',
    edits: [{ file: 'applicants/applicant-tenant.interceptor.js', find: 'if (rec && !allowed.includes(', replace: 'if (false && rec && !allowed.includes(' }],
    files: ['69-phase7a-rbac-final-matrix.test.mjs'],
    expect: ['P7AR-APPLICANT-TENANT-01'],
  },
  // ── Phase 7A-RBAC REV-082: last administrator through /users/:id ─────────
  {
    id: 'NC-46', priority: 'last administrator via user administration',
    gate: 'deactivating, soft-deleting or changing the role / agency of a user can never remove the last active administrator of any tenant it administers (D-01 completed by REV-082)',
    mutation: 'the user-account transaction skips the last-administrator re-evaluation (update and soft delete)',
    edits: [{ file: 'users/users.service.js', find: 'await verifyAdministration();', replace: 'void verifyAdministration;', count: 2 }],
    files: ['71-phase7a-rbac-rev082-last-admin.test.mjs'],
    expect: ['P7AR-REV082-DEACTIVATE-LAST-01', 'P7AR-REV082-DELETE-LAST-01', 'P7AR-REV082-ROLE-LAST-01', 'P7AR-REV082-MULTI-TENANT-01'],
  },
  {
    id: 'NC-47', priority: 'last administrator via user administration under concurrency',
    gate: 'a user-account change that can remove an administrator takes the D-01 membership lock of every related tenant, so it serializes with membership changes and other account changes (REV-082)',
    mutation: 'the user-account transaction takes no tenant-membership lock',
    edits: [{ file: 'users/users.service.js', find: 'const locked = guardAdministration ? await (0, tenant_admin_invariant_1.lockTenantMembers)(tx, lockHint) : [];', replace: 'const locked = guardAdministration ? lockHint : [];' }],
    files: ['71-phase7a-rbac-rev082-last-admin.test.mjs'],
    expect: ['P7AR-REV082-CONCURRENT-MEMBERSHIP-01', 'P7AR-REV082-CONCURRENT-USERS-01'],
  },
  // PD-REV082-01 (approved 2026-12-07, doc 88 §9).
  {
    id: 'NC-48', priority: 'global revocation removes the last administrator (Roles UI)',
    gate: 'a Roles UI revocation of tenants:manage-members that would leave a previously administered active company without an administrator is refused in its transaction (PD-REV082-01)',
    mutation: 'the Roles UI applies the requested grant difference without the last-administrator evaluation',
    edits: [{ file: 'roles/roles.service.js', find: 'administrationImpact = (await (0, tenant_admin_invariant_1.guardGlobalAdministration)(tx, applyGrants)).impact;', replace: 'await applyGrants();' }],
    files: ['72-pd-rev082-01-global-admin.test.mjs'],
    expect: ['P7AR-PD082-ROLES-UI-REFUSED-01'],
  },
  {
    id: 'NC-49', priority: 'global revocation removes the last administrator (change set)', mode: 'source',
    gate: 'a permission change set that would leave a previously administered active company without an administrator is refused on its final state and rolled back completely (PD-REV082-01, A7-17)',
    mutation: 'permission-core applies the change-set entries without the administration guard',
    edits: [{ file: 'prisma/permissions/permission-core.cjs', find: 'administrationImpact = (await administrationGuard(c, changeSet.entries, applyEntries)).impact;', replace: 'await applyEntries();' }],
    files: ['scripts/permissions/tests/permission-safety.test.mjs'], testNamePattern: '^A7-17 ',
    expect: ['A7-17'],
  },
  {
    id: 'NC-50', priority: 'global and tenant-local administration changes interleave',
    gate: 'tenant-local administration changes take the administration lock SHARED before their company locks, so a global grant change (EXCLUSIVE) waits for them and is evaluated on the committed state (PD-REV082-01 coordination)',
    mutation: 'lockTenantMembers no longer takes the shared administration lock',
    edits: [{ file: 'tenants/tenant-admin-invariant.js', find: 'await tx.$executeRaw `SELECT pg_advisory_xact_lock_shared(hashtextextended(${exports.ADMINISTRATION_LOCK_KEY}, 0))`;', replace: 'void exports.ADMINISTRATION_LOCK_KEY;' }],
    files: ['72-pd-rev082-01-global-admin.test.mjs'],
    expect: ['P7AR-PD082-CONCURRENT-DEACTIVATION-01', 'P7AR-PD082-CONCURRENT-MEMBERSHIP-01', 'P7AR-PD082-CONCURRENT-OVERRIDE-01'],
  },
  // Doc 104 step 1 (RP-D1, RP-D2, approved 2026-12-17).
  {
    id: 'NC-51', priority: 'report paging order',
    gate: 'a plain report orders by its sort keys and then by the row key (primary id, then each joined id), so LIMIT/OFFSET pages neither repeat nor skip a row (doc 104 RP-D1)',
    mutation: 'the legacy report engine no longer appends the row key',
    edits: [{ file: 'reports/reports.service.js', find: 'for (const alias of [primaryAlias, ...joins.map(j => j.alias)]) {', replace: 'for (const alias of []) {' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD1-PAGES-DEFAULT-01', 'D104-RPD1-PAGES-SORTED-01'],
  },
  {
    id: 'NC-52', priority: 'report total for one-to-many sources',
    gate: 'a plain report\'s total counts the rows the data query returns, so a client paging up to total reaches every parent/child row (doc 104 RP-D2)',
    mutation: 'total reverts to the distinct primary-row count',
    edits: [{ file: 'reports/reports.service.js', find: 'total = Number(countResult[0]?.rowTotal ?? 0);', replace: 'total = Number(countResult[0]?.primaryTotal ?? 0);' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD2-JOIN-TOTAL-01'],
  },
  // Doc 104 step 2 (RP-D3, approved 2026-12-17).
  {
    id: 'NC-53', priority: 'grouped report validation',
    gate: 'a grouped or aggregate-only definition with a column or sort key that is neither grouped nor aggregated is refused with a 400 at save, preview, run and export (doc 104 RP-D3)',
    mutation: 'the shape check returns before validating grouped and aggregate-only reports',
    edits: [{ file: 'reports/report-shape.js', find: "if (shape === 'plain')\n        return shape;", replace: 'return shape;' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD3-INVALID-DEFINITION-01', 'D104-RPD3-STORED-INVALID-01'],
  },
  {
    id: 'NC-54', priority: 'grouped report order',
    gate: 'a grouped report orders by its sort keys and then by every grouped column, so groups that tie on the sort keys have a fixed order and pages neither repeat nor skip a group (doc 104 RP-D3)',
    mutation: 'the group key is no longer appended to the ORDER BY',
    edits: [{ file: 'reports/report-shape.js', find: 'for (const c of known.filter((k) => k.isGrouped))', replace: 'for (const c of known.filter((k) => false))' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD3-GROUPED-SORTED-AGG-01', 'D104-RPD3-GROUPED-DEFAULT-01'],
  },
  {
    id: 'NC-55', priority: 'grouped report total',
    gate: 'a grouped report\'s total is the number of groups, not the number of rows on the page (doc 104 RP-D3)',
    mutation: 'total reverts to at most the rows of the requested page',
    edits: [{ file: 'reports/reports.service.js', find: 'total = Number(countResult[0]?.groupTotal ?? 0);', replace: 'total = Math.min(Number(countResult[0]?.groupTotal ?? 0), Number(limit));' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD3-GROUPED-SORTED-AGG-01', 'D104-RPD3-GROUPED-DEFAULT-01'],
  },
  {
    id: 'NC-56', priority: 'aggregation allow-list',
    gate: 'a stored aggregation outside COUNT, SUM, AVG, MIN and MAX is refused with a 400 and never interpolated into SQL (doc 104 RP-D3)',
    mutation: 'the allow-list check accepts any stored aggregation',
    edits: [{ file: 'reports/report-shape.js', find: 'if (!exports.REPORT_AGGREGATES.includes(fn)) {', replace: 'if (false) {' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD3-STORED-INVALID-01'],
  },
  {
    id: 'NC-57', priority: 'export truncation marker',
    gate: 'an export that leaves rows out says so in the file and in X-Report-Truncated (doc 104 RP-D4)',
    mutation: 'the export never reports a truncation (the pre-step-3 silent cut-off)',
    edits: [{ file: 'reports/reports.service.js', find: 'const truncated = exportTruncationOf(rawRows.length, total);', replace: 'const truncated = undefined;' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD4-EXPORT-TRUNCATED-01'],
  },
  {
    id: 'NC-58', priority: 'export truncation marker',
    gate: 'a complete export carries no truncation marker (doc 104 RP-D4)',
    mutation: 'an export that holds every row is also marked as cut off',
    edits: [{ file: 'reports/reports.service.js', find: 'return Number(total) > returned ?', replace: 'return Number(total) >= returned ?' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD4-EXPORT-COMPLETE-01'],
  },
  {
    id: 'NC-59', priority: 'export truncation marker',
    gate: 'the truncation marker is in the Excel file, not only in the response header (doc 104 RP-D4)',
    mutation: 'the Excel writer drops the marker line',
    edits: [{ file: 'reports/reports.service.js', find: 'if (truncationLine) {', replace: 'if (false) {' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD4-EXPORT-TRUNCATED-01'],
  },
  {
    id: 'NC-60', priority: 'export truncation header',
    gate: 'X-Report-Truncated carries the returned and the total row count (doc 104 RP-D4)',
    mutation: 'the header reports the returned count as the total',
    edits: [{ file: 'reports/reports.controller.js', find: '`${truncated.returned}/${truncated.total}`', replace: '`${truncated.returned}/${truncated.returned}`' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD4-EXPORT-TRUNCATED-01'],
  },
  {
    id: 'NC-61', priority: 'export cap per format',
    gate: 'an Excel export holds up to 10,000 rows (doc 104 RP-D4b)',
    mutation: 'the Excel export cap back to 1,000 rows',
    edits: [{ file: 'reports/reports.service.js', find: '[report_dto_1.ExportFormat.EXCEL]: 10_000,', replace: '[report_dto_1.ExportFormat.EXCEL]: 1_000,' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD4-EXPORT-TRUNCATED-01'],
  },
  {
    id: 'NC-62', priority: 'export cap per format',
    gate: 'a Word export holds at most 1,000 rows: at 10,000 rows Word needs 1.7–4.1 GB (doc 104 RP-D4b, §14.1)',
    mutation: 'the Word export cap raised to 10,000 rows',
    edits: [{ file: 'reports/reports.service.js', find: '[report_dto_1.ExportFormat.WORD]: 1_000,', replace: '[report_dto_1.ExportFormat.WORD]: 10_000,' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD4-EXPORT-TRUNCATED-01'],
  },
  {
    id: 'NC-63', priority: 'run cap unchanged',
    gate: 'run stays capped at 1,000 rows; only an export uses the larger cap of its format (doc 104 RP-D4b)',
    // A first version raised only clampRunLimit's default maximum and was NOT
    // caught: run() and executeReport() each clamp to 1,000, so one layer alone
    // changes nothing. This one raises the run cap itself.
    mutation: 'the run cap (REPORTS_RUN_MAX_LIMIT) raised to the export cap',
    edits: [{ file: 'reports/reports.service.js', find: 'exports.REPORTS_RUN_MAX_LIMIT = 1000;', replace: 'exports.REPORTS_RUN_MAX_LIMIT = 10000;' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD4-EXPORT-TRUNCATED-01'],
  },
  {
    id: 'NC-64', priority: 'PDF row numbers at the export cap',
    gate: 'a PDF export of 10,000 rows prints row 10000 on one line (doc 104 RP-D4b)',
    mutation: 'the PDF serial column fixed at 24pt again, so a 5-digit row number wraps',
    edits: [{ file: 'reports/reports.service.js', find: "const snW = Math.max(24, Math.ceil(doc.font('Helvetica').fontSize(7).widthOfString(String(Math.max(rows.length, 1)))) + 8);", replace: 'const snW = 24;' }],
    files: ['74-doc104-report-paging.test.mjs'],
    expect: ['D104-RPD4-EXPORT-TRUNCATED-01'],
  },
  // Doc 104 step 4 (RP-D5 … RP-D7): the tenant-safe runtime. Test file 75
  // drives the compiled services in-process from the disposable copy
  // (SECFIX_DIST_DIR), so a mutated build is what the tests run.
  {
    id: 'NC-65', priority: 'safe runtime row key',
    gate: 'every composed statement ends with the row key, so pages neither repeat nor skip (doc 104 RP-D5)',
    mutation: 'the row key is no longer appended to the composed ORDER BY',
    edits: [{ file: 'saas/reports/runtime/compose-sql.js', find: "    for (const alias of [def.primaryAlias, ...joinAliases])\n        orderTerms.push(`${(0, sql_guards_1.colRef)(alias, 'id')} ${keyDir}`);\n", replace: '' }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD5-SAFE-DEFAULT-ORDER-01', 'D104-RPD5-COMPOSER-ALL-SOURCES-01'],
  },
  {
    id: 'NC-66', priority: 'safe runtime saved sort',
    gate: 'the safe runtime orders by the report\'s saved sort keys (doc 104 RP-D5; they used to be dropped)',
    mutation: 'executeReportTenantSafe passes no sort keys to the composer again',
    edits: [{ file: 'reports/reports.service.js', find: 'columns: cols, sorts, page: opts.page', replace: 'columns: cols, sorts: [], page: opts.page' }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD5-SAFE-SAVED-SORTS-01'],
  },
  {
    id: 'NC-67', priority: 'safe runtime default order',
    gate: 'without a sort the composer orders by <primary>."createdAt" DESC, as the legacy engine (doc 104 RP-D5)',
    mutation: 'the createdAt DESC default is no longer added',
    edits: [{ file: 'saas/reports/runtime/compose-sql.js', find: "    if (!orderTerms.length)\n        orderTerms.push(`${(0, sql_guards_1.colRef)(def.primaryAlias, 'createdAt')} DESC`);\n", replace: '' }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD5-COMPOSER-ALL-SOURCES-01'],
  },
  {
    id: 'NC-68', priority: 'safe runtime grouped reports',
    gate: 'Phase 2C: a supported summary must never return raw rows (previously blanket refusal under RP-D6)',
    mutation: 'discard the shape before composition, restoring the raw-row regression',
    edits: [{ file: 'reports/reports.service.js', find: 'const cols = report.columns ?? [];', replace: 'const cols = (report.columns ?? []).map(c => c.columnName ?? c);' }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD6-SAFE-GROUPED-01'],
  },
  {
    id: 'NC-69', priority: 'safe runtime primaryTotal',
    gate: 'primaryTotal counts the distinct primary rows of a joined source (doc 104 RP-D5, §5.6 item 5)',
    mutation: 'primaryTotal counts every joined row',
    edits: [{ file: 'saas/reports/runtime/compose-sql.js', find: 'const primaryCount = joinAliases.length ? `count(DISTINCT', replace: 'const primaryCount = false ? `count(DISTINCT' }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD5-SAFE-JOIN-TOTAL-01'],
  },
  {
    id: 'NC-70', priority: 'unwired service order',
    gate: 'TenantSafeReportsService builds the composer\'s statement, with the caller\'s order (doc 104 RP-D7)',
    mutation: 'the service drops the caller\'s order before composing',
    edits: [{ file: 'saas/reports/runtime/tenant-safe-reports.service.js', find: 'sorts: (req.orderBy ?? []).map(', replace: 'sorts: [].map(' }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD7-SERVICE-DELEGATES-01'],
  },
  {
    id: 'NC-71', priority: 'safe runtime row-key direction',
    gate: 'the row key follows the direction of the first sort key (doc 104 RP-D5, §5.1)',
    mutation: 'the row key is always DESC',
    edits: [{ file: 'saas/reports/runtime/compose-sql.js', find: "const keyDir = requested.length ? requested[0].direction : 'DESC';", replace: "const keyDir = 'DESC';" }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD5-SAFE-SAVED-SORTS-01', 'D104-RPD5-COMPOSER-ALL-SOURCES-01'],
  },
  // Doc 104 RP-D9 (a): the safe runtime reads stored report filters.
  {
    id: 'NC-72', priority: "safe runtime stored filters",
    gate: "a stored report filter selects the same rows in the safe runtime as in the legacy engine (doc 104 RP-D9)",
    mutation: "the adapter drops every stored filter",
    edits: [{ file: 'reports/reports.service.js', find: "const filters = safeFiltersOf(report.filters ?? [], m.def.fields);", replace: "const filters = [];" }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD9-SAFE-STORED-FILTERS-01', 'D104-RPD9-SAFE-FILTER-REFUSED-01'],
  },
  {
    id: 'NC-73', priority: "safe filter operator map",
    gate: "each legacy operator maps to its SQL operator (doc 104 RP-D9)",
    mutation: "ne maps to = instead of !=",
    edits: [{ file: 'reports/safe-report-filters.js', find: "eq: '=', ne: '!=',", replace: "eq: '=', ne: '='," }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD9-SAFE-STORED-FILTERS-01'],
  },
  {
    id: 'NC-74', priority: "safe filter like",
    gate: "like is a case-insensitive substring match, %value% (doc 104 RP-D9)",
    mutation: "the value is no longer wrapped in %",
    edits: [{ file: 'reports/safe-report-filters.js', find: "return { field, op, value: `%${text}%` };", replace: "return { field, op, value: text };" }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD9-SAFE-STORED-FILTERS-01'],
  },
  {
    id: 'NC-75', priority: "safe filter value guard",
    gate: "a value the composer guard refuses is a 400, not a 500 (doc 104 RP-D9)",
    mutation: "the adapter no longer checks the value before the composer",
    edits: [{ file: 'reports/safe-report-filters.js', find: "    if (typeof out === 'string' && (0, sql_guards_1.looksLikeUnsafeSql)(out))\n        throw invalidValue(field);\n", replace: "" }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD9-SAFE-FILTER-REFUSED-01'],
  },
  {
    id: 'NC-76', priority: "safe filter unknown field",
    gate: "a filter on a field the source does not have is a 400, not a 500 (doc 104 RP-D9)",
    mutation: "the unknown-field refusal is removed",
    edits: [{ file: 'reports/safe-report-filters.js', find: "if (!field || !Object.prototype.hasOwnProperty.call(fields, field)) {", replace: "if (false) {" }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD9-SAFE-FILTER-REFUSED-01'],
  },
  {
    id: 'NC-77', priority: "safe filter number parse",
    gate: "a number that does not parse is a 400, not a 500 (doc 104 RP-D9)",
    mutation: "the number parse check is removed",
    edits: [{ file: 'reports/safe-report-filters.js', find: "if (text.trim() === '' || !Number.isFinite(out))\n            throw invalidValue(field);", replace: "if (false)\n            throw invalidValue(field);" }],
    files: ['75-doc104-safe-runtime-paging.test.mjs'],
    expect: ['D104-RPD9-SAFE-FILTER-REFUSED-01'],
  },
  {
    id: 'NC-78', priority: "report snapshot isolation",
    gate: "a report's statements read one REPEATABLE READ snapshot (doc 104 RP-D8)",
    mutation: "the SET TRANSACTION is removed, so the transaction runs at READ COMMITTED",
    edits: [{ file: 'reports/report-snapshot.js', find: "        await tx.$executeRaw `SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;\n", replace: '' }],
    files: ['76-doc104-report-snapshot.test.mjs'],
    expect: ['D104-RPD8-ONE-SNAPSHOT-01', 'D104-RPD8-WRITE-BETWEEN-STATEMENTS-01'],
  },
  {
    id: 'NC-79', priority: "report snapshot read only",
    gate: "the report snapshot is READ ONLY (doc 104 RP-D8)",
    mutation: "READ ONLY is dropped from the SET TRANSACTION",
    edits: [{ file: 'reports/report-snapshot.js', find: "REPEATABLE READ, READ ONLY`", replace: "REPEATABLE READ`" }],
    files: ['76-doc104-report-snapshot.test.mjs'],
    expect: ['D104-RPD8-ONE-SNAPSHOT-01'],
  },
  {
    id: 'NC-80', priority: "legacy rows in snapshot",
    gate: "the legacy engine reads its rows in the same snapshot as its count (doc 104 RP-D8)",
    mutation: "the legacy data query runs outside the snapshot transaction",
    edits: [{ file: 'reports/reports.service.js', find: "rows = await db.$queryRaw(dataSql);", replace: "rows = await this.prisma.$queryRaw(dataSql);" }],
    files: ['76-doc104-report-snapshot.test.mjs'],
    expect: ['D104-RPD8-ONE-SNAPSHOT-01', 'D104-RPD8-WRITE-BETWEEN-STATEMENTS-01'],
  },
  {
    id: 'NC-81', priority: "safe count in snapshot",
    gate: "the safe runtime reads its count in the same snapshot as its rows (doc 104 RP-D8)",
    mutation: "the safe count query runs outside the snapshot transaction",
    edits: [{ file: 'reports/reports.service.js', find: "const totalRows = await db.$queryRawUnsafe(composed.countSql", replace: "const totalRows = await this.prisma.$queryRawUnsafe(composed.countSql" }],
    files: ['76-doc104-report-snapshot.test.mjs'],
    expect: ['D104-RPD8-ONE-SNAPSHOT-01', 'D104-RPD8-WRITE-BETWEEN-STATEMENTS-01'],
  },
  {
    id: 'NC-82', priority: "report snapshot transaction",
    gate: "a report's statements run in one transaction (doc 104 RP-D8)",
    mutation: "no transaction: each statement runs on its own, as before RP-D8",
    edits: [{ file: 'reports/report-snapshot.js', find: "return prisma.$transaction(async (tx) => {", replace: "return (async (f) => f(prisma))(async (tx) => {" }],
    files: ['76-doc104-report-snapshot.test.mjs'],
    expect: ['D104-RPD8-ONE-SNAPSHOT-01', 'D104-RPD8-WRITE-BETWEEN-STATEMENTS-01'],
  },
  {
    id: 'NC-83', priority: "report engine parity: tenant scope",
    gate: "neither report engine returns a row of another tenant, over every READY source (doc 105)",
    mutation: "the legacy engine treats every caller as cross-tenant (no tenant predicate)",
    edits: [{ file: 'reports/reports.service.js', find: "const reportTenant = (0, report_tenant_scope_1.reportTenantOf)(caller);", replace: "const reportTenant = null;" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PARITY-SOURCES-01'],
  },
  {
    id: 'NC-84', priority: "safe agencies source: soft delete",
    gate: "the safe agencies source excludes soft-deleted agencies (doc 105 PR-01)",
    mutation: "softDelete false on the safe agencies source, as before PR-01",
    edits: [{ file: 'saas/reports/runtime/report-sources.js', find: "primaryAlias: 'ag',\n        softDelete: true,", replace: "primaryAlias: 'ag',\n        softDelete: false," }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR01-SOFT-DELETED-AGENCY-01'],
  },
  {
    id: 'NC-85', priority: "safe agencies source: contactPerson",
    gate: "a stored agencies report with contactPerson runs in the safe runtime (doc 105 PR-04)",
    mutation: "the safe registry without contactPerson, as before PR-04",
    edits: [{ file: 'saas/reports/runtime/report-sources.js', find: "    contactPerson: { alias: 'ag', dbCol: 'contactPerson', type: 'string', label: 'Contact' },\n", replace: "" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR04-UNKNOWN-COLUMN-01'],
  },
  {
    id: 'NC-86', priority: "safe runtime: unknown column",
    gate: "an unknown stored column is a 400 REPORT.COLUMN_UNKNOWN, not a 500 (doc 105 PR-04)",
    mutation: "no column check: the composer throws a plain Error (HTTP 500), as before PR-04",
    edits: [{ file: 'saas/reports/runtime/report-projection.js', find: "if (!known(key) ||", replace: "if (false ||" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR04-UNKNOWN-COLUMN-01'],
  },
  {
    id: 'NC-87', priority: "safe runtime: column headings",
    gate: "a column heading is the report's stored displayName (doc 105 PR-05)",
    mutation: "registry labels only, as before PR-05",
    edits: [{ file: 'reports/reports.service.js', find: "label: storedHeading.get(c.key) ?? c.label", replace: "label: c.label" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR05-COLUMN-HEADINGS-01'],
  },
  {
    id: 'NC-88', priority: "safe runtime: NULL-stamped rows (adapter)",
    gate: "the safe runtime attributes a NULL-stamped row to its owner's tenant, primary and joined (doc 105 PR-02)",
    mutation: "the adapter passes no owner term, as before PR-02 (stamp-only)",
    edits: [{ file: 'reports/reports.service.js', find: "            ownerTenantTerm: (table, alias) => (0, report_tenant_scope_1.consistencyTerms)([{ table, alias }])[0],\n", replace: "" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR02-NULL-STAMPED-ROW-01', 'D105-PR02-NULL-STAMPED-JOINED-ROW-01'],
  },
  {
    id: 'NC-89', priority: "safe runtime: NULL-stamped joined rows",
    gate: "a NULL-stamped joined row is attached when its owner is in the tenant (doc 105 PR-02)",
    mutation: "the composer renders joins without attribution (stored-column equality)",
    edits: [{ file: 'saas/reports/runtime/compose-sql.js', find: "ctx.ownerTenantTerm ? { ownerTenantTerm: ctx.ownerTenantTerm, param: '$1' } : undefined", replace: "undefined" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR02-NULL-STAMPED-JOINED-ROW-01'],
  },
  {
    id: 'NC-90', priority: "safe runtime: NULL-stamped primary rows",
    gate: "a NULL-stamped primary row is returned when its owner is in the tenant (doc 105 PR-02)",
    mutation: "the where builder ignores the owner term for the primary table",
    edits: [{ file: 'saas/reports/where-builder.js', find: "parts.push(ctx.ownerTenantTerm\n", replace: "parts.push(false\n" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR02-NULL-STAMPED-ROW-01'],
  },
  {
    id: 'NC-91', priority: "safe runtime: owner attribution never wider",
    gate: "a NULL-stamped row whose owner is in another tenant, or missing, is not returned by the builder's own term (doc 105 PR-02; the adapter's consistency terms are a second guard)",
    mutation: "every NULL-stamped row counts for the tenant (the owner condition dropped)",
    edits: [{ file: 'saas/reports/where-builder.js', find: "return `(${stampRef} = ${param} OR (${stampRef} IS NULL AND (${owner})))`;", replace: "return `(${stampRef} = ${param} OR ${stampRef} IS NULL)`;" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR02-BUILDER-NEVER-WIDER-01'],
  },
  {
    id: 'NC-92', priority: "safe runtime: stamp conflict (REV-045)",
    gate: "a stamped row whose stamp conflicts with its owner is still excluded with owner attribution on (doc 105 PR-02)",
    mutation: "the adapter drops the primary consistency term",
    edits: [{ file: 'reports/reports.service.js', find: "            ...(0, report_tenant_scope_1.consistencyTerms)([{ table: m.def.primaryTable, alias: m.def.primaryAlias }]),\n", replace: "" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR02-NEVER-WIDER-01'],
  },
  {
    id: 'NC-93', priority: "safe runtime: agency scope (adapter)",
    gate: "report rows follow the list pages' agency restriction (doc 105 PR-03)",
    mutation: "the adapter applies no agency scope (every report tenant-wide, as legacy)",
    edits: [{ file: 'reports/reports.service.js', find: "agencyScope: (0, report_agency_scope_1.reportAgencyScope)(m.def, caller),", replace: "agencyScope: { kind: 'none' }," }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR03-AGENCY-SCOPE-01', 'D105-PR03-LIST-PARITY-01'],
  },
  {
    id: 'NC-94', priority: "safe runtime: employee view grants",
    gate: "an agency user's employees report includes the employees granted to the agency with canView (doc 105 PR-03)",
    mutation: "own agency only, grants ignored (the safe runtime before PR-03)",
    edits: [{ file: 'reports/report-agency-scope.js', find: "{ kind: 'agency', agencyId, employeeViewGrants: true }", replace: "{ kind: 'agency', agencyId }" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR03-AGENCY-SCOPE-01', 'D105-PR03-LIST-PARITY-01'],
  },
  {
    id: 'NC-95', priority: "safe runtime: canView",
    gate: "a grant without canView does not widen an employees report (doc 105 PR-03)",
    mutation: "every grant counts, canView ignored",
    edits: [{ file: 'saas/reports/where-builder.js', find: " AND \"g\".\"canView\" = true))", replace: "))" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR03-AGENCY-SCOPE-01'],
  },
  {
    id: 'NC-96', priority: "safe runtime: agency-bound roles",
    gate: "Agency Manager / Agency User see only their own agency in the agencies source (doc 105 PR-03)",
    mutation: "agency-bound roles treated as tenant-level roles",
    edits: [{ file: 'reports/report-agency-scope.js', find: "if (!(caller?.role ?? '').toString().trim() || isAgencyBoundRole(caller?.role)) {", replace: "if (false) {" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR03-AGENCY-SCOPE-01'],
  },
  {
    id: 'NC-97', priority: "safe runtime: vehicles tenant-wide",
    gate: "the vehicles source is not restricted by agency, as the vehicles list (doc 105 PR-03)",
    mutation: "vehicles restricted to the user's own agency (the safe runtime before PR-03)",
    edits: [{ file: 'reports/report-agency-scope.js', find: "        case 'vehicles':\n            return { kind: 'none' };\n", replace: "" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR03-AGENCY-SCOPE-01', 'D105-PR03-LIST-PARITY-01'],
  },
  {
    id: 'NC-98', priority: "safe runtime: platform users",
    gate: "platform users get no agency restriction in reports, as in the lists (doc 105 PR-03)",
    mutation: "platform authority ignored by the agency scope",
    edits: [{ file: 'reports/report-agency-scope.js', find: "if ((0, tenant_authority_1.hasPlatformAuthority)(caller))", replace: "if (false)" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR03-AGENCY-SCOPE-01', 'D105-PR03-LIST-PARITY-01'],
  },
  {
    id: 'NC-99', priority: "safe runtime: agency-bound role without agency",
    gate: "an agency-bound role without an agency sees no agency (doc 105 PR-03)",
    mutation: "no restriction instead of none",
    edits: [{ file: 'reports/report-agency-scope.js', find: "return agencyId ? { kind: 'agency', agencyId } : { kind: 'deny' };", replace: "return agencyId ? { kind: 'agency', agencyId } : { kind: 'none' };" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR03-AGENCY-SCOPE-01'],
  },
  {
    id: 'NC-100', priority: "safe runtime: caller without role",
    gate: "a caller without a role name fails closed to its own agency on the agencies source (doc 105 PR-03)",
    mutation: "a missing role treated as a tenant-level role",
    edits: [{ file: 'reports/report-agency-scope.js', find: "if (!(caller?.role ?? '').toString().trim() || isAgencyBoundRole(caller?.role)) {", replace: "if (isAgencyBoundRole(caller?.role)) {" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR03-AGENCY-SCOPE-01'],
  },
  {
    id: 'NC-101', priority: 'safe runtime: response column types',
    gate: "the response metadata carries the legacy column types (doc 105 PR-06)",
    mutation: "the adapter returns the safe registry's internal type (uuid, decimal)",
    edits: [{ file: 'reports/reports.service.js', find: 'type: (0, report_column_type_1.responseColumnType)(c.type, legacyFields[c.key]?.type),', replace: 'type: c.type,' }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR06-COLUMN-TYPES-01'],
  },
  {
    id: 'NC-102', priority: 'safe runtime: response column types',
    gate: "responseColumnType maps to the legacy type (doc 105 PR-06)",
    mutation: "responseColumnType returns the internal type unchanged",
    edits: [{ file: 'reports/report-column-type.js', find: "    if (typeof legacyType === 'string' && legacyType)\n        return legacyType;\n", replace: '    return safeType;\n' }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR06-COLUMN-TYPES-01'],
  },
  {
    id: 'NC-103', priority: 'safe runtime: decimal values',
    gate: "the safe runtime returns amounts exactly as the database driver gives them, as the legacy engine (doc 105 PR-06)",
    mutation: "the adapter converts every decimal row value (an object with toFixed) to a JavaScript number",
    edits: [{ file: 'reports/reports.service.js', find: "rows: composed.shape === 'plain' ? rows :", replace: "rows: composed.shape === 'plain' ? rows.map(r => Object.fromEntries(Object.entries(r).map(([k,v]) => [k, v && typeof v.toFixed === 'function' ? Number(v) : v]))) :" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR06-DECIMAL-PRECISION-01', 'D105-PR06-EXPORT-COMPAT-01'],
  },
  {
    id: 'NC-104', priority: 'safe runtime: default order',
    gate: "employees_documents has no safe-only default sort (doc 105 PR-07)",
    mutation: "the removed default sort (empLastName ASC) is restored",
    edits: [{ file: 'saas/reports/runtime/report-sources.js', find: "            docCreatedAt: { alias: 'd', dbCol: 'createdAt', type: 'date', label: 'Doc Created At' },\n        },\n    }),\n    employees_work_permits:", replace: "            docCreatedAt: { alias: 'd', dbCol: 'createdAt', type: 'date', label: 'Doc Created At' },\n        },\n        defaultSort: { field: 'empLastName', direction: 'ASC' },\n    }),\n    employees_work_permits:" }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR07-DEFAULT-ORDER-01'],
  },
  {
    id: 'NC-105', priority: 'safe runtime: explicit sort',
    gate: "a report's own sort keys are applied (doc 105 PR-07, doc 104 RP-D5)",
    mutation: "the composer ignores the stored sort keys",
    edits: [{ file: 'saas/reports/runtime/compose-sql.js', find: 'const requested = req.sorts?.length ? req.sorts :', replace: 'const requested = false ? req.sorts :' }],
    files: ['77-doc105-engine-parity.test.mjs'],
    expect: ['D105-PR07-DEFAULT-ORDER-01'],
  },
  // Doc 105 §12 (Phase 1, financial export formatting): each control puts
  // back one incorrect behaviour of the exporters; the test that guards it
  // must fail on the file it reads (Excel cells, PDF text, Word table).
  {
    id: 'NC-106', priority: 'financial export: quoted Decimal (§12 NC 1)',
    gate: 'money columns are formatted as amounts, not through JSON.stringify (doc 105 §12)',
    mutation: 'no column is classified as money: every Decimal goes through formatValue (JSON.stringify), as before §12',
    edits: [{ file: 'reports/reports.service.js', find: 'return columns.map((col) => (0, report_money_format_1.moneyColumnOf)(report?.dataSource, col.key, Array.isArray(report?.columns) ? report.columns : null));', replace: 'return columns.map(() => null);' }],
    files: ['78-financial-export-format.test.mjs', '77-doc105-engine-parity.test.mjs'],
    expect: ['FINEXP-EXCEL-NUMERIC-01', 'FINEXP-PDF-CONTENT-01', 'FINEXP-WORD-CONTENT-01', 'D105-PR06-EXPORT-COMPAT-01'],
  },
  {
    id: 'NC-107', priority: 'financial export: Excel text cells (§12 NC 2)',
    gate: 'Excel amounts are native numbers with a two-decimal format (doc 105 §12)',
    mutation: 'the Excel amount is written as its text instead of a number',
    edits: [{ file: 'reports/reports.service.js', find: "cell.value = m.value;\n                        cell.numFmt = m.numFmt;", replace: 'cell.value = m.text;' }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-EXCEL-NUMERIC-01', 'FINEXP-HTTP-EXPORT-01'],
  },
  {
    id: 'NC-108', priority: 'financial export: precision guard (§12 NC 3)',
    gate: 'an amount Excel cannot hold exactly stays exact text (doc 105 §12)',
    mutation: 'the 15-digit and round-trip checks are removed: every amount becomes an Excel number',
    edits: [
      { file: 'reports/report-money-format.js', find: 'if (significantDigits(text) <= exports.EXCEL_EXACT_DIGITS) {', replace: 'if (true) {' },
      { file: 'reports/report-money-format.js', find: 'if (Number.isFinite(n) && n.toFixed(scale) === text) {', replace: 'if (Number.isFinite(n)) {' },
    ],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-PRECISION-FALLBACK-01', 'FINEXP-OTHER-SOURCES-01'],
  },
  {
    id: 'NC-109', priority: 'financial export: silent rounding (§12 NC 3)',
    gate: 'an amount with more decimals than the scale is shown with all of them (doc 105 §12)',
    mutation: 'the amount is rounded to the column scale (two decimals)',
    edits: [{ file: 'reports/report-money-format.js', find: 'const text = d.toFixed(scale);', replace: 'const text = d.toFixed(spec.scale);' }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-PRECISION-FALLBACK-01', 'FINEXP-OTHER-SOURCES-01'],
  },
  {
    id: 'NC-110', priority: 'financial export: trailing zeros in PDF and Word (§12 NC 4)',
    gate: 'PDF and Word show the amount with its scale, trailing zeros kept (doc 105 §12)',
    mutation: 'PDF and Word print the JavaScript number (0.1 for 0.10, 1500 for 1500.00)',
    edits: [{ file: 'reports/report-money-format.js', find: "if (cell.kind === 'number' || cell.kind === 'text')\n        return cell.text;", replace: "if (cell.kind === 'number')\n        return String(cell.value);\n    if (cell.kind === 'text')\n        return cell.text;" }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-PDF-CONTENT-01', 'FINEXP-WORD-CONTENT-01'],
  },
  {
    id: 'NC-111', priority: 'financial export: NULL as zero (§12 NC 5)',
    gate: 'a NULL amount is an empty cell, never zero (doc 105 §12)',
    mutation: 'a NULL amount is formatted as 0',
    edits: [{ file: 'reports/report-money-format.js', find: "if (value === null || value === undefined)\n        return { kind: 'blank' };", replace: 'if (value === null || value === undefined)\n        value = 0;' }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-EXCEL-NUMERIC-01', 'FINEXP-PDF-CONTENT-01', 'FINEXP-WORD-CONTENT-01'],
  },
  {
    id: 'NC-112', priority: 'financial export: negative sign (§12 NC 6)',
    gate: 'a negative amount keeps its sign (doc 105 §12)',
    mutation: 'the absolute value is exported',
    edits: [{ file: 'reports/report-money-format.js', find: 'if (d.isZero())\n        d = new client_1.Prisma.Decimal(0);', replace: 'd = d.abs();\n    if (d.isZero())\n        d = new client_1.Prisma.Decimal(0);' }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-EXCEL-NUMERIC-01', 'FINEXP-PDF-CONTENT-01', 'FINEXP-WORD-CONTENT-01'],
  },
  {
    id: 'NC-113', priority: 'financial export: identifiers as numbers (§12 NC 7)',
    gate: 'non-money columns keep the former formatting; a digit-only text stays text (doc 105 §12)',
    mutation: 'a digit-only text value is written to Excel as a number (leading zeros lost)',
    edits: [{ file: 'reports/reports.service.js', find: 'cell.value = this.formatValue(row[col.key]);', replace: "cell.value = (typeof row[col.key] === 'string' && /^\\d+$/.test(row[col.key])) ? Number(row[col.key]) : this.formatValue(row[col.key]);" }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-EXCEL-NUMERIC-01', 'FINEXP-NON-MONEY-UNCHANGED-01'],
  },
  {
    id: 'NC-114', priority: 'financial export: engine divergence (§12 NC 8)',
    gate: 'both engines format money identically (doc 105 §12, PR-06)',
    mutation: 'the money formatting is applied only when the safe runtime is off',
    edits: [{ file: 'reports/reports.service.js', find: 'return columns.map((col) => (0, report_money_format_1.moneyColumnOf)(report?.dataSource,', replace: 'return columns.map((col) => this.flags?.tenantSafeReportsEnabled?.() ? null : (0, report_money_format_1.moneyColumnOf)(report?.dataSource,' }],
    files: ['78-financial-export-format.test.mjs', '77-doc105-engine-parity.test.mjs'],
    expect: ['FINEXP-ENGINE-PARITY-01', 'FINEXP-EXCEL-NUMERIC-01', 'D105-PR06-EXPORT-COMPAT-01'],
  },
  {
    id: 'NC-115', priority: 'financial export: stored values (§12 NC 9)',
    gate: 'an export never writes a financial value (doc 105 §12, DB-02)',
    mutation: 'the export truncates the stored company amounts of the tenant to one decimal',
    edits: [{ file: 'reports/reports.service.js', find: 'const truncated = exportTruncationOf(rawRows.length, total);', replace: `if (report.dataSource === 'finance') await this.prisma.$executeRawUnsafe('UPDATE financial_records SET "companyDisbursedAmount" = trunc("companyDisbursedAmount", 1) WHERE "companyDisbursedAmount" <> trunc("companyDisbursedAmount", 1) AND "tenantId" = $1', caller?.tenantId ?? null);\n        const truncated = exportTruncationOf(rawRows.length, total);` }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-STORED-VALUES-01', 'FINEXP-HTTP-EXPORT-01'],
  },
  {
    id: 'NC-116', priority: 'financial export: source visibility (§12 NC 10)',
    gate: 'the export keeps the per-source permission gate (finance:read) (SEC-08)',
    mutation: 'export no longer checks the source permission',
    edits: [{ file: 'reports/reports.service.js', find: 'await this.assertSourcePermitted(report.dataSource, caller);\n        const cap = exports.REPORTS_EXPORT_MAX_ROWS[format];', replace: 'const cap = exports.REPORTS_EXPORT_MAX_ROWS[format];' }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-SOURCE-VISIBILITY-01'],
  },
  {
    id: 'NC-117', priority: 'financial export: COUNT is a counter',
    gate: 'COUNT of an amount column is not money (doc 105 §12)',
    mutation: 'COUNT of an amount column is formatted as money',
    edits: [{ file: 'reports/report-money-format.js', find: "if (stored?.isAggregated && String(stored.aggregationType ?? '').trim().toUpperCase() === 'COUNT')\n        return null;", replace: '' }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-PRECISION-FALLBACK-01'],
  },
  {
    id: 'NC-118', priority: 'financial export: PDF alignment and clipping',
    gate: 'PDF amounts are right-aligned and never cut off (doc 105 §12)',
    mutation: 'PDF amounts are drawn left-aligned at the base size with an ellipsis, as other cells',
    edits: [{ file: 'reports/reports.service.js', find: 'if (natural <= width) {', replace: 'if (true) {\n            doc.text(text, x, y, { width, ellipsis: true });\n            return;\n        }\n        if (natural <= width) {' }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-PDF-CONTENT-01', 'FINEXP-PRECISION-FALLBACK-01'],
  },
  {
    id: 'NC-119', priority: 'financial export: Word alignment',
    gate: 'Word amounts are right-aligned (doc 105 §12)',
    mutation: 'the right alignment of Word amount paragraphs is removed',
    edits: [{ file: 'reports/reports.service.js', find: 'alignment: docx_1.AlignmentType.RIGHT, ', replace: '' }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-WORD-CONTENT-01'],
  },
  {
    id: 'NC-120', priority: 'financial export: Word amount on one line',
    gate: 'a Word amount wider than its cell gets a smaller font instead of breaking (doc 105 §12)',
    mutation: 'every Word amount keeps the base font size',
    edits: [{ file: 'reports/report-money-format.js', find: 'if (em * basePt <= availablePt)', replace: 'if (true)' }],
    files: ['78-financial-export-format.test.mjs'],
    expect: ['FINEXP-WORD-CONTENT-01'],
  },
  // ── Phase 2A (doc 106 §17): synthetic report compatibility and historical
  // data preservation. Each mutation runs on a disposable copy of the build;
  // the source tree and every existing database stay untouched.
  {
    id: 'NC-121', priority: 'Phase 2A: tenant predicate',
    gate: 'the default engine restricts a tenant caller to its tenant (doc 106 §8)',
    mutation: 'tableTenantPredicate returns no predicate (tenant callers become unscoped)',
    edits: [{ file: 'reports/report-tenant-scope.js', find: '    if (!expr)\n        return null;', replace: '    if (true)\n        return null;' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-A03-DEFAULT-TENANT-52'],
  },
  {
    id: 'NC-122', priority: 'Phase 2A: ownership conflict check',
    gate: 'a stored tenant that conflicts with the owner tenant is never trusted (REV-045)',
    mutation: 'the consistency expression becomes COALESCE(stamp, owner): conflicting rows count for their stamp',
    edits: [{ file: 'reports/report-tenant-scope.js', find: 'const consistent = (stamp, owner) => `(CASE WHEN', replace: 'const consistent = (stamp, owner) => `COALESCE((${stamp}), (${owner}))`; const consistentUnused = (stamp, owner) => `(CASE WHEN' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-A03-DEFAULT-TENANT-52', 'P2A-A04-CONFLICTS-EXCLUDED'],
  },
  {
    id: 'NC-123', priority: 'Phase 2A: platform authority from a role name',
    gate: 'only a platform_admins row grants the unscoped report view, never the role name (BD-01)',
    mutation: 'reportTenantOf also treats the role name "System Admin" as platform authority',
    edits: [{ file: 'reports/report-tenant-scope.js', find: '    if ((0, tenant_authority_1.hasPlatformAuthority)(caller))\n        return null;\n    const own', replace: "    if ((0, tenant_authority_1.hasPlatformAuthority)(caller) || caller?.role === 'System Admin')\n        return null;\n    const own" }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-A07-ROLE-NAME-NOT-PLATFORM'],
  },
  {
    id: 'NC-124', priority: 'Phase 2A: cross-tenant financial record',
    gate: 'an unstamped record owned by another tenant is never attributed to the caller tenant (BD-09)',
    mutation: 'the default engine also admits every row whose stored tenantId is NULL, whoever owns it',
    edits: [{ file: 'reports/report-tenant-scope.js', find: 'return client_1.Prisma.sql `(${client_1.Prisma.raw(expr(alias))}) = ${tenantId}`;', replace: 'return client_1.Prisma.sql `((${client_1.Prisma.raw(expr(alias))}) = ${tenantId} OR ${client_1.Prisma.raw(`${alias}."tenantId"`)} IS NULL)`;' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-A05-OTHER-TENANT-EXCLUDED'],
  },
  {
    id: 'NC-125', priority: 'Phase 2A: platform rows excluded',
    gate: 'the platform creator keeps the 68 records of the stored finance report with the flag OFF',
    mutation: 'reportTenantOf ignores platform authority (platform callers are scoped to their selected tenant)',
    edits: [{ file: 'reports/report-tenant-scope.js', find: '    if ((0, tenant_authority_1.hasPlatformAuthority)(caller))\n        return null;\n    const own', replace: '    if (false)\n        return null;\n    const own' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-A02-DEFAULT-PLATFORM-68'],
  },
  {
    id: 'NC-126', priority: 'Phase 2A: finance:read',
    gate: 'the finance source needs finance:read for every caller, platform included (SEC-08)',
    mutation: 'the finance source loses its permission requirement',
    edits: [{ file: 'reports/reports.service.js', find: "    finance: 'finance:read',", replace: "    finance_disabled: 'finance:read'," }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-F01-PERSONA-MATRIX'],
  },
  {
    id: 'NC-127', priority: 'Phase 2A: documents:read',
    gate: 'document report sources need documents:read (R-09)',
    mutation: 'employees_documents loses its joined documents:read requirement and documents_with_type needs employees:read instead',
    edits: [
      { file: 'reports/reports.service.js', find: "    employees_documents: ['documents:read'],", replace: '    employees_documents: [],' },
      { file: 'reports/reports.service.js', find: "    documents_with_type: 'documents:read',", replace: "    documents_with_type: 'employees:read'," },
    ],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-F01-PERSONA-MATRIX'],
  },
  {
    id: 'NC-128', priority: 'Phase 2A: private report access',
    gate: 'a private report is reachable by its creator and explicit same-tenant sharees only',
    mutation: 'any same-tenant caller with reports:read, and anyone for an untenanted report, gets RUN access',
    edits: [{ file: 'reports/reports.service.js', find: "        if (report.visibility === 'PUBLIC_IN_TENANT' && sameTenant) {", replace: '        if (sameTenant || !report.tenantId) {' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-A09-PRIVATE-FINANCE', 'P2A-D01-UNSTAMPED-PRIVATE'],
  },
  {
    id: 'NC-129', priority: 'Phase 2A: LEFT JOIN',
    gate: 'a parent row stays when its joined documents are excluded (doc 106 §11)',
    mutation: 'a tenant-scoped join becomes an INNER JOIN',
    edits: [{ file: 'reports/reports.service.js', find: '${j.joinType} JOIN "${j.table}" AS ${j.alias} ON (${j.on})', replace: 'INNER JOIN "${j.table}" AS ${j.alias} ON (${j.on})' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-C01-EMPLOYEE-DOCUMENTS'],
  },
  {
    id: 'NC-130', priority: 'Phase 2A: joined-document leakage',
    gate: 'joined documents follow the caller tenant and ownership consistency (REV-045)',
    mutation: 'the joined table loses its tenant predicate',
    edits: [{ file: 'reports/reports.service.js', find: 'const childScope = reportTenant ? (0, report_tenant_scope_1.tableTenantPredicate)(j.table, j.alias, reportTenant) : null;', replace: 'const childScope = null;' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-C01-EMPLOYEE-DOCUMENTS'],
  },
  {
    id: 'NC-131', priority: 'Phase 2A: duplicate financial records',
    gate: 'an export holds each authorized record once',
    mutation: 'the export repeats its first row',
    edits: [{ file: 'reports/reports.service.js', find: 'const rows = (0, confidential_locators_1.sanitizeExportRows)(rawRows);', replace: 'const rows = (0, confidential_locators_1.sanitizeExportRows)([...rawRows, ...rawRows.slice(0, 1)]);' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-A10-RUN-EXPORT-PARITY'],
  },
  {
    id: 'NC-132', priority: 'Phase 2A: decimal precision',
    gate: 'amounts come back exactly as stored (doc 105 PR-06)',
    mutation: 'the default engine turns every Decimal into a single-precision float',
    edits: [{ file: 'reports/reports.service.js', find: "out[k] = typeof v === 'bigint' ? Number(v) : v;", replace: "out[k] = typeof v === 'bigint' ? Number(v) : (v !== null && typeof v === 'object' && typeof v.toFixed === 'function' && typeof v.plus === 'function' ? Math.fround(Number(v.toString())) : v);" }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-B01-EXACT-DECIMALS'],
  },
  {
    id: 'NC-133', priority: 'Phase 2A: monetary formatting',
    gate: 'Excel money cells keep the Phase 1 two-decimal number format (doc 105 §12)',
    mutation: 'Excel money cells get a one-decimal grouped format',
    edits: [{ file: 'reports/report-money-format.js', find: "numFmt: scale > 0 ? `0.${'0'.repeat(scale)}` : '0'", replace: "numFmt: scale > 0 ? '#,##0.0' : '0'" }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-B03-EXPORT-FORMAT'],
  },
  {
    id: 'NC-134', priority: 'Phase 2A: unauthorized export',
    gate: 'export applies the same report access check as run',
    mutation: 'export skips the report access check',
    edits: [{ file: 'reports/reports.service.js', find: "    async export(id, format, locale = 'en', caller) {\n        const report = await this.loadReportRaw(id);\n        if (caller)", replace: "    async export(id, format, locale = 'en', caller) {\n        const report = await this.loadReportRaw(id);\n        if (false)" }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-A09-PRIVATE-FINANCE'],
  },
  {
    id: 'NC-135', priority: 'Phase 2A: orphan attribution',
    gate: 'attendance records of a missing employee are never reported as employee-based rows (doc 100 F-4)',
    mutation: 'the parent-exists term is always true: orphan records become ordinary rows',
    edits: [{ file: 'reports/historical-orphans.js', find: 'return `EXISTS (SELECT 1 FROM "${rule.parentTable}" xo WHERE xo."id" = ${alias}."${rule.parentColumn}")`;', replace: 'return `TRUE`;' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-E01-ATTENDANCE-ORPHANS'],
  },
  {
    id: 'NC-136', priority: 'Phase 2A: orphan accounting',
    gate: 'orphan records excluded from the rows are reported separately with their count (doc 100 F-4)',
    mutation: 'the separate orphan count is always 0',
    edits: [{ file: 'reports/historical-orphans.js', find: 'count: Number(row?.orphanCount ?? 0),', replace: 'count: 0,' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-E01-ATTENDANCE-ORPHANS'],
  },
  {
    id: 'NC-137', priority: 'Phase 2A: tenantId backfill',
    gate: 'no report path stamps historical rows (DB-02, DB-05)',
    mutation: 'run back-fills attendance_records.tenantId from the employee',
    edits: [{ file: 'reports/reports.service.js', find: 'const safeLimit = this.clampRunLimit(opts.limit);', replace: 'await this.prisma.$executeRawUnsafe(\'UPDATE "attendance_records" a SET "tenantId" = e."tenantId" FROM "employees" e WHERE e.id = a."employeeId" AND a."tenantId" IS NULL AND e."tenantId" IS NOT NULL\'); const safeLimit = this.clampRunLimit(opts.limit);' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-G01-NO-DATA-OR-SCHEMA-CHANGE'],
  },
  {
    id: 'NC-138', priority: 'Phase 2A: unintended data modification',
    gate: 'exporting changes no stored row, not even a timestamp (DB-02)',
    mutation: 'export moves updatedAt of every exported financial record by one millisecond',
    edits: [{ file: 'reports/reports.service.js', find: 'const truncated = exportTruncationOf(rawRows.length, total);', replace: 'const truncated = exportTruncationOf(rawRows.length, total); { const __ids = rawRows.map((r) => r.id).filter((x) => typeof x === \'string\'); if (__ids.length) await this.prisma.$executeRawUnsafe(\'UPDATE "financial_records" SET "updatedAt" = "updatedAt" + interval \\\'1 millisecond\\\' WHERE id = ANY($1::text[])\', __ids); }' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-G01-NO-DATA-OR-SCHEMA-CHANGE'],
  },
  // ── Phase 2B (doc 107): report access decisions and the platform financial review ──
  {
    id: 'NC-139', priority: 'Phase 2B: missing platform check',
    gate: 'the financial review is served only to OPERATOR/SUPER platform administrators (PD-1, BD-01)',
    mutation: 'the @PlatformOnly(OPERATOR) decorator of GET /platform/financial-review is removed',
    edits: [{ file: 'finance/platform-financial-review.controller.js', find: "(0, tenant_authority_1.PlatformOnly)('OPERATOR'),", replace: '' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-A01-REVIEW-ACCESS-MATRIX'],
  },
  {
    id: 'NC-140', priority: 'Phase 2B: missing finance permission check',
    gate: 'platform authority alone is not enough: finance:read is required as well (REV-081 composition)',
    mutation: 'the @RequirePermission(finance:read) decorator of the review is removed',
    edits: [{ file: 'finance/platform-financial-review.controller.js', find: "(0, require_permission_decorator_1.RequirePermission)('finance:read'),", replace: '' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-A01-REVIEW-ACCESS-MATRIX', 'P2B-A02-REVOCATION-BETWEEN-REQUESTS'],
  },
  {
    id: 'NC-141', priority: 'Phase 2B: failed audit',
    gate: 'global financial data is never released when its audit entry cannot be recorded (fail closed)',
    mutation: 'a failed platform-finance audit insert is swallowed instead of refusing the request',
    edits: [{ file: 'finance/platform-finance-audit.js', find: 'throw platformAuditUnavailable();', replace: 'return;' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-C01-AUDIT-FAIL-CLOSED-REVIEW', 'P2B-C02-UNSCOPED-PLATFORM-FINANCE-REPORT-AUDITED'],
  },
  {
    id: 'NC-142', priority: 'Phase 2B: unaudited unscoped platform finance report',
    gate: 'every unscoped platform finance preview, run and export is audited before release',
    mutation: 'the audit of the unscoped platform finance report path is skipped',
    edits: [{ file: 'reports/reports.service.js', find: "if (!reportTenant && primaryTable === 'financial_records') {", replace: 'if (false) {' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-C02-UNSCOPED-PLATFORM-FINANCE-REPORT-AUDITED', 'P2B-C03-AUDIT-ACCOUNTING'],
  },
  {
    id: 'NC-143', priority: 'Phase 2B: missing conflict visibility',
    gate: 'a record whose stored tenant differs from its derived owner tenant is shown as CONFLICT (exactly 14)',
    mutation: 'stored ≠ derived is classified MATCHING',
    edits: [{ file: 'finance/platform-financial-review.service.js', find: `AND b."stored" <> b."owner" THEN 'CONFLICT'`, replace: `AND b."stored" <> b."owner" THEN 'MATCHING'` }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-B01-POPULATION-AND-CLASSES', 'P2B-B02-CONFLICTS-ONLY'],
  },
  {
    id: 'NC-144', priority: 'Phase 2B: conflict leakage into tenant totals',
    gate: 'conflict amounts are totalled separately and never in the attributed totals',
    mutation: 'conflict rows are summed into the attributed bucket',
    edits: [{ file: 'finance/platform-financial-review.service.js', find: `(CASE WHEN s."cls" IN ('MATCHING', 'INFERRED') THEN 'ATTRIBUTED' ELSE s."cls" END) AS bucket`, replace: `(CASE WHEN s."cls" IN ('MATCHING', 'INFERRED', 'CONFLICT') THEN 'ATTRIBUTED' ELSE s."cls" END) AS bucket` }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-B02-CONFLICTS-ONLY', 'P2B-B03-TENANT-FILTER-AND-EXACT-TOTALS'],
  },
  {
    id: 'NC-145', priority: 'Phase 2B: conflict attributed to a tenant',
    gate: 'a conflict record is attributed to no tenant (byTenant, attributedTenantId)',
    mutation: 'conflict rows are attributed to their derived owner tenant',
    edits: [{ file: 'finance/platform-financial-review.service.js', find: `(CASE WHEN c."cls" IN ('MATCHING', 'INFERRED') THEN c."owner" ELSE NULL END) AS "attributed"`, replace: `(CASE WHEN c."cls" IN ('MATCHING', 'INFERRED', 'CONFLICT') THEN c."owner" ELSE NULL END) AS "attributed"` }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-B02-CONFLICTS-ONLY', 'P2B-B03-TENANT-FILTER-AND-EXACT-TOTALS'],
  },
  {
    id: 'NC-146', priority: 'Phase 2B: cross-tenant share listing',
    gate: 'PD-2 = B: a share confers visibility only when the report belongs to the selected tenant (enforced in the query)',
    mutation: 'the share branch of the report list loses its tenant fence',
    edits: [{ file: 'reports/reports.service.js', find: 'ors.push({ tenantId: selectedTenant, shares: { some: { userId: caller.id } } });', replace: 'ors.push({ shares: { some: { userId: caller.id } } });' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-D02-CROSS-TENANT-SHARE-LISTING'],
  },
  {
    id: 'NC-147', priority: 'Phase 2B: missing tenant validates a share',
    gate: 'PD-2: a session without a selected tenant never gains a report through a share',
    mutation: 'without a selected tenant the share branch is added without any tenant constraint',
    edits: [{ file: 'reports/reports.service.js', find: 'if (selectedTenant) {\n            ors.push({ tenantId: selectedTenant, shares', replace: '{\n            ors.push({ tenantId: selectedTenant || undefined, shares' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-D02-NO-TENANT-NEVER-VALIDATES-SHARE'],
  },
  {
    id: 'NC-148', priority: 'Phase 2B: agency omission in the default engine',
    gate: 'PD-4 = B: the PR-03(a) agency scope applies to the default report engine too',
    mutation: 'the default engine drops the agency predicate',
    edits: [{ file: 'reports/reports.service.js', find: 'conditions.push(agencyTerm);', replace: 'void agencyTerm;' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-F04-DEFAULT-AGENCY-SCOPE'],
  },
  {
    id: 'NC-149', priority: 'Phase 2B: invalid grants',
    gate: 'only a canView = true employee grant widens the agency scope; canView = false opens nothing (both engines)',
    mutation: 'the canView condition of the grant subquery is dropped',
    edits: [{ file: 'reports/report-agency-scope.js', find: ' AND "g"."canView" = true))', replace: '))' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-F04-DEFAULT-AGENCY-SCOPE', 'P2A-C05-BD10-SHARING'],
  },
  {
    id: 'NC-150', priority: 'Phase 2B: overbroad documents',
    gate: 'the review returns no documents, attachments or storage locators — only the approved fields',
    mutation: 'the review rows carry the storage locators of the record attachments',
    edits: [{ file: 'finance/platform-financial-review.service.js', find: 's."cls" AS "classification", s."attributed" AS "attributedTenantId", s."parentState"', replace: 's."cls" AS "classification", s."attributed" AS "attributedTenantId", s."parentState", (SELECT string_agg(a."fileUrl", \',\') FROM "financial_record_attachments" a WHERE a."financialRecordId" = s."id") AS "attachments"' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-B01-POPULATION-AND-CLASSES'],
  },
  {
    id: 'NC-151', priority: 'Phase 2B: aggregate/page mismatch',
    gate: 'per-currency totals cover the whole filtered set, never only the page',
    mutation: 'totals are computed over the current page only',
    edits: [{ file: 'finance/platform-financial-review.service.js', find: 'FROM scoped s WHERE ${classWhere}\n        GROUP BY 1, 2\n      ), tenant_totals AS (', replace: 'FROM (SELECT * FROM scoped x ORDER BY x."transactionDate" DESC, x."id" ASC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}) s WHERE ${classWhere}\n        GROUP BY 1, 2\n      ), tenant_totals AS (' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-B03-TENANT-FILTER-AND-EXACT-TOTALS'],
  },
  {
    id: 'NC-152', priority: 'Phase 2B: unexpected write',
    gate: 'the review is read-only: no business row changes (DB-02)',
    mutation: 'each review read moves updatedAt of every financial record by one millisecond',
    edits: [{ file: 'finance/platform-financial-review.service.js', find: 'const scopeTotal = exports.REVIEW_CLASSES.reduce(', replace: 'await this.prisma.$executeRawUnsafe(\'UPDATE "financial_records" SET "updatedAt" = "updatedAt" + interval \\\'1 millisecond\\\'\'); const scopeTotal = exports.REVIEW_CLASSES.reduce(' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-G01-NO-DATA-OR-SCHEMA-CHANGE'],
  },
  {
    id: 'NC-153', priority: 'Phase 2B: tenant filter semantics',
    gate: 'tenant filter T = stored tenant OR derived owner tenant is T (conflicts appear under both tenants)',
    mutation: 'the tenant filter matches the stored tenant only',
    edits: [{ file: 'finance/platform-financial-review.service.js', find: '(c."stored" = ${tenantId} OR c."owner" = ${tenantId})', replace: '(c."stored" = ${tenantId})' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-B03-TENANT-FILTER-AND-EXACT-TOTALS'],
  },
  {
    id: 'NC-154', priority: 'Phase 2B: safe engine fallback',
    gate: 'PD-1 = A: the safe engine refuses a call without tenant context; no fallback to the less restricted engine',
    mutation: 'without tenant context the safe engine falls back to the default engine',
    edits: [{ file: 'reports/reports.service.js', find: 'if (!tenant) {\n            throw new common_1.BadRequestException({\n                code: \'REPORT.TENANT_CONTEXT_REQUIRED\',', replace: 'if (!tenant) { return this.executeReport(report, opts, caller, rowCap); }\n        if (false) {\n            throw new common_1.BadRequestException({\n                code: \'REPORT.TENANT_CONTEXT_REQUIRED\',' }],
    files: ['79-phase2a-report-compatibility.test.mjs'],
    expect: ['P2A-A11-SAFE-VS-HISTORICAL-PLATFORM'],
  },
  {
    id: 'NC-155', priority: 'Phase 2B: unvalidated tenant override',
    gate: 'PD-2: the selected-tenant override of a platform caller is validated against server context',
    mutation: 'an override naming a non-existent tenant is accepted',
    edits: [{ file: 'reports/reports.service.js', find: 'if (!exists)\n                throw (0, tenant_authority_1.tenantSelectionDenied)();', replace: 'if (false)\n                throw (0, tenant_authority_1.tenantSelectionDenied)();' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-D01-TENANT-OVERRIDE-VALIDATED'],
  },
  {
    id: 'NC-156', priority: 'Phase 2B: guessed owner',
    gate: 'a record whose owner cannot be determined is UNRESOLVED, never guessed or attributed',
    mutation: 'an undeterminable owner is classified MATCHING',
    edits: [{ file: 'finance/platform-financial-review.service.js', find: `WHEN b."owner" IS NULL THEN 'UNRESOLVED'`, replace: `WHEN b."owner" IS NULL THEN 'MATCHING'` }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-B05-UNRESOLVED-NEVER-GUESSED'],
  },
  {
    id: 'NC-157', priority: 'Phase 2C: full group count',
    gate: 'the total counts all groups, including those on later pages',
    mutation: 'count only one output group',
    edits: [{ file: 'saas/reports/runtime/compose-sql.js', find: 'SELECT count(*)::int AS n FROM (SELECT', replace: 'SELECT LEAST(1, count(*))::int AS n FROM (SELECT' }],
    files: ['81-phase2c-report-shapes.test.mjs'],
    expect: ['P2C-02-PAGES'],
  },
  {
    id: 'NC-158', priority: 'Phase 2C: empty summary',
    gate: 'an empty input has a single aggregate row',
    mutation: 'hide the empty summary',
    edits: [{ file: 'saas/reports/runtime/compose-sql.js', find: 'const sql = `SELECT ${selectExpr}', replace: "const sql = shape === 'aggregate' ? `SELECT ${selectExpr} FROM ${fromWhere} HAVING count(*) > 0` : `SELECT ${selectExpr}" }],
    files: ['81-phase2c-report-shapes.test.mjs'],
    expect: ['P2C-03-EMPTY'],
  },
  {
    id: 'NC-159', priority: 'Phase 2C: currency boundary',
    gate: 'no monetary aggregation without a single currency per group',
    mutation: 'accept monetary summaries across currencies',
    edits: [{ file: 'saas/reports/runtime/report-projection.js', find: 'if (!currencyScoped &&', replace: 'if (false &&' }],
    files: ['81-phase2c-report-shapes.test.mjs'],
    expect: ['P2C-04-REFUSALS'],
  },
  {
    id: 'NC-160', priority: 'Phase 2C: grouped ties',
    gate: 'the complete group key breaks equal aggregate sorts',
    mutation: 'remove the final group-key term',
    edits: [{ file: 'saas/reports/runtime/report-projection.js', find: '(columns, sorting, def.fields) : [],', replace: '(columns, sorting, def.fields).slice(0, -1) : [],' }],
    files: ['81-phase2c-report-shapes.test.mjs'],
    expect: ['P2C-02-PAGES'],
  },
  {
    id: 'NC-161', priority: 'Phase 2C: authorized review denials',
    gate: 'each invalid review query has one DENIED event',
    mutation: 'skip the authorized invalid-query audit',
    edits: [{ file: 'finance/platform-financial-review.service.js', find: "if (tenantDenied || e?.response?.code === 'VALIDATION.INVALID')", replace: "if (tenantDenied)" }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-C03-AUDIT-ACCOUNTING'],
  },
  {
    id: 'NC-162', priority: 'Phase 2C: missing grouping key',
    gate: 'data and count use the complete group key',
    mutation: 'remove GROUP BY from the data query only',
    edits: [{ file: 'saas/reports/runtime/compose-sql.js', find: '${fromWhere}${groupBy}${orderBy}', replace: '${fromWhere}${orderBy}' }],
    files: ['81-phase2c-report-shapes.test.mjs'],
    expect: ['P2C-02-PAGES'],
  },
  {
    id: 'NC-163', priority: 'Phase 2C: summary filters',
    gate: 'grouped and aggregate-only reports honor the same filters as plain rows',
    mutation: 'discard the filter only for summaries',
    edits: [{ file: 'saas/reports/runtime/compose-sql.js', find: 'buildTenantSafeWhere)(def, req.filters ?? [], ctx)', replace: "buildTenantSafeWhere)(def, shape === 'plain' ? req.filters ?? [] : [], ctx)" }],
    files: ['81-phase2c-report-shapes.test.mjs'],
    expect: ['P2C-03-EMPTY'],
  },
  {
    id: 'NC-164', priority: 'Phase 2C: review date precision',
    gate: 'every date and ordered ID agrees with the database across pages',
    mutation: 'add a millisecond during date conversion',
    edits: [{ file: 'finance/platform-financial-review.service.js', find: 'new Date(r.transactionDate)', replace: 'new Date(r.transactionDate + 1)' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-B01-POPULATION-AND-CLASSES'],
  },
  // REV-07 / REV-04 (doc 112): controls of the verification tests. They are
  // NOT part of the 47 Phase 2A–2C controls (NC-68, NC-86, NC-103,
  // NC-121..NC-164) and are run and reported separately.
  {
    id: 'NC-165', priority: 'REV-07: Express 5 query parser',
    gate: 'the running application keeps the extended query contract',
    mutation: "remove app.set('query parser', 'extended') from the bootstrap",
    edits: [{ file: 'main.js', find: "app.set('query parser', 'extended');", replace: '' }],
    files: ['82-rev07-http-routing.test.mjs'],
    expect: ['REV07-03-EXTENDED-QUERY-PARSER'],
  },
  {
    id: 'NC-166', priority: 'REV-07: route priority',
    gate: 'named diagnostics GET routes are matched before the @All wildcard',
    mutation: 'register the wildcard handler first (an earlier duplicate method definition moves it to the front of the prototype)',
    edits: [{ file: 'saas/tenancy/diagnostics.controller.js', find: '    context() {\n        this.assertSafeStaging();\n        const ctx', replace: "    catchProduction() {\n        this.assertSafeStaging();\n        return { ok: false, error: 'method_not_allowed' };\n    }\n    context() {\n        this.assertSafeStaging();\n        const ctx" }],
    files: ['82-rev07-http-routing.test.mjs'],
    expect: ['REV07-01-NAMED-ROUTES-BEFORE-WILDCARD'],
  },
  {
    id: 'NC-167', priority: 'REV-07: tenant context middleware',
    gate: 'the tenant context middleware runs once for every prefixed request',
    mutation: 'bind the middleware to a path no request uses',
    edits: [{ file: 'saas/tenancy/tenancy.module.js', find: ".forRoutes({ path: '{*path}', method: common_1.RequestMethod.ALL });", replace: ".forRoutes({ path: 'rev07-nc-167-unused', method: common_1.RequestMethod.ALL });" }],
    files: ['82-rev07-http-routing.test.mjs'],
    expect: ['REV07-02-TENANT-MIDDLEWARE-ONCE'],
  },
  {
    id: 'NC-168', priority: 'REV-04: time-zone drift in the review dates',
    gate: 'review dates are exact UTC instants whatever the process time zone',
    mutation: 'shift each review date by the process time-zone offset (zero under TZ=UTC)',
    edits: [{ file: 'finance/platform-financial-review.service.js', find: 'new Date(r.transactionDate)', replace: 'new Date(r.transactionDate - new Date(r.transactionDate).getTimezoneOffset() * 60000)' }],
    files: ['80-phase2b-platform-financial-review.test.mjs'],
    expect: ['P2B-B06-ORDER-UTC-INDEPENDENT'],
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

/**
 * Phase 7A-RBAC (E5) — a source-mode control: the guarding node:test files of
 * `root` (a disposable source copy, or backend/ itself for the unmutated run),
 * TAP reporter, on their own throwaway PostgreSQL cluster (no fixture, no
 * server). Outcomes come from the TAP report (parseTapOutcomes).
 */
function runSourceFiles(root, files, testNamePattern = null) {
  const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap',
    ...(testNamePattern ? ['--test-name-pattern', testNamePattern] : []), ...files.map((f) => join(root, f))], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], timeout: NODE_TESTS_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024,
    env: assertSafeChildEnv({ PATH: process.env.PATH, HOME: process.env.HOME || CHILD_HOME, TZ: 'UTC', LANG: 'C.UTF-8' }),
  });
  const res = parseTapOutcomes(r.stdout);
  const loadFailures = (String(r.stdout) + String(r.stderr)).split('\n').filter((l) => /SyntaxError|ERR_MODULE_NOT_FOUND|Cannot find module/.test(l)).length;
  // A failing guarding test exits 1: that is the expected, normal exit of a caught control.
  const nodeTestExit = r.error?.code === 'ETIMEDOUT' ? null : r.status;
  return { res, nodeTestExit, signal: r.signal ?? (r.error?.code === 'ETIMEDOUT' ? 'TIMEOUT' : null), loadFailures, servedFrom: root, testsDistDir: join(root, 'dist'), tapTail: String(r.stdout).slice(-4000) };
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
    const { result: run, error, record } = c.mode === 'source'
      ? await withDisposableSource(
        { backendDir: BACKEND_DIR, root: join(NC_ROOT, c.id), edits: c.edits, timeoutMs: CONTROL_TIMEOUT_MS, label: c.id },
        (copy) => runSourceFiles(copy.root, c.files, c.testNamePattern ?? null),
      )
      : await withDisposableDist(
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
      if (!run.res.length) {
        verdict = 'INVALID_RUN';
        verdictReason = 'No guarding test returned a result';
      }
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
  const selected = CONTROLS.filter((x) => !only || only.has(x.id));
  const allFiles = [...new Set(selected.filter((c) => c.mode !== 'source').flatMap((c) => c.files))].sort();
  const sourceFiles = [...new Set(selected.filter((c) => c.mode === 'source').flatMap((c) => c.files))].sort();
  if (allFiles.length) {
    const run = await runFiles(lock.token, allFiles, join(AUTH_DIST, 'src', 'main.js'));
    const s = summarize(run.res);
    report.restored = { note: 'run on the authoritative, never-mutated dist', testFiles: allFiles, counts: s.counts, notPassing: s.notPassing, loadFailures: run.loadFailures, green: run.res.length > 0 && s.notPassing.length === 0 && run.loadFailures === 0 && run.nodeTestExit === 0 };
    console.log(`UNMUTATED  ${report.restored.green ? 'GREEN' : 'NOT GREEN'} ${JSON.stringify(s.counts)}`);
  } else report.restored = { note: 'no dist-mode control selected', testFiles: [], green: true };
  if (sourceFiles.length) {
    // Phase 7A-RBAC (E5): the guarding source tests on the authoritative, never-mutated source (full files, no name filter).
    const src0 = sourceTreeHash(BACKEND_DIR).hash;
    const run = runSourceFiles(BACKEND_DIR, sourceFiles);
    const s = summarize(run.res);
    const unchanged = sourceTreeHash(BACKEND_DIR).hash === src0;
    report.restoredSource = { note: 'run on the authoritative, never-mutated source', testFiles: sourceFiles, counts: s.counts, notPassing: s.notPassing, loadFailures: run.loadFailures, sourceUnchanged: unchanged,
      green: s.notPassing.filter((x) => x.outcome !== 'SKIPPED').length === 0 && run.loadFailures === 0 && run.nodeTestExit === 0 && unchanged && run.res.length > 0 };
    console.log(`UNMUTATED-SOURCE ${report.restoredSource.green ? 'GREEN' : 'NOT GREEN'} ${JSON.stringify(s.counts)}`);
    // The same files in an UNMUTATED disposable copy: proves the copy itself is a
    // faithful environment (a missing directory would otherwise look like a
    // failed control rather than a broken copy).
    const base = await withDisposableSource({ backendDir: BACKEND_DIR, root: join(NC_ROOT, 'UNMUTATED-SOURCE-COPY'), edits: [], timeoutMs: CONTROL_TIMEOUT_MS, label: 'unmutated-source-copy' },
      (copy) => runSourceFiles(copy.root, sourceFiles));
    const bs = base.result ? summarize(base.result.res) : { counts: {}, notPassing: [] };
    report.restoredSourceCopy = { note: 'run in an unmutated disposable source copy', testFiles: sourceFiles, counts: bs.counts, notPassing: bs.notPassing, error: base.error ? String(base.error.message ?? base.error) : null,
      disposed: base.record.disposed, authoritativeUnchanged: base.record.authoritativeUnchanged,
      green: !base.error && !!base.result && bs.notPassing.filter((x) => x.outcome !== 'SKIPPED').length === 0 && base.result.loadFailures === 0 && base.result.nodeTestExit === 0 && base.result.res.length > 0 && base.record.disposed && base.record.authoritativeUnchanged };
    console.log(`UNMUTATED-SOURCE-COPY ${report.restoredSourceCopy.green ? 'GREEN' : 'NOT GREEN'} ${JSON.stringify(bs.counts)}`);
  }
} finally {
  await finalize('end of run');
}
console.log(`authoritative dist ${report.artifact.unchanged ? 'unchanged' : 'CHANGED'} (${report.artifact.treeSha256Before.slice(0, 16)}… → ${report.artifact.treeSha256After.slice(0, 16)}…); copies disposed: ${report.copiesDisposed}`);
const ok = report.controls.every((c) => c.verdict === 'CAUGHT') && report.restored?.green && (report.restoredSource ? report.restoredSource.green : true) && (report.restoredSourceCopy ? report.restoredSourceCopy.green : true) && report.artifact.unchanged && report.copiesDisposed;
process.exit(ok ? 0 : 1);
