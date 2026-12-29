"""AO-1A revision 2: the complete proposed object inventory and the final
relationship inventory (doc 102 §4.4, §4.8; doc 102A §E, §F).

Data only, plus reconciliation helpers used by generate_appendix.py.
Documentation tooling: it reads the repository (migration SQL, the
production-shaped catalog evidence, git history) and writes markdown. It
connects to no database and changes nothing.

Rules encoded here (doc 102 §4.3, revision 2):
  R-FK-1  A database foreign key is allowed only when BOTH the child and the
          parent table are new (created by AO-1). PostgreSQL implements a
          foreign key with internal triggers on both tables
          (evidence/ao-1a/rev2/fk-internal-triggers-result.txt), and AO-D13
          prohibits any new trigger or interception mechanism on a
          pre-existing table.
  R-FK-2  Every reference that touches a pre-existing table, as parent or as
          child, is application-enforced (O3).
  R-FK-3  Foreign keys between new tables use ON DELETE RESTRICT and
          ON UPDATE RESTRICT (identifiers are immutable).
"""

# ---------------------------------------------------------------------------
# Changes to the 12 new tables of the 14 migrations, as AO-1C would re-issue
# them (revision 2). Columns are added; foreign keys to pre-existing tables
# are not created (R-FK-1).
# ---------------------------------------------------------------------------
REISSUE_ADD_COLUMNS = {
    'appointments': [('subjectRefSnapshot', 'text')],
    'document_procurements': [('documentTypeNameSnapshot', 'text')],
    'document_requirement_refs': [('documentTypeNameSnapshot', 'text')],
    'profile_note_reminders': [('privateNoteId', 'text')],
}
REISSUE_NOTES = {
    'appointments': '5 FKs to existing tables not created (O3); `subjectRefSnapshot` added (AO-D16)',
    'appointment_events': 'FK `appointmentId` → `appointments` kept (new → new), ON UPDATE RESTRICT',
    'document_procurements': 'FK `documentTypeId` → `document_types` not created (O3); `documentTypeNameSnapshot` added',
    'document_requirement_refs': '4 FKs to existing tables not created (O3); `documentTypeNameSnapshot` added',
    'financial_batches': '2 FKs to existing tables not created (O3)',
    'notification_dedup_ledger': 'unchanged',
    'notification_digest_items': 'FKs `ledgerId` → `notification_dedup_ledger` and `runId` → `notification_digest_runs` kept (new → new)',
    'notification_digest_runs': 'unchanged',
    'notification_subject_ledger': 'unchanged',
    'profile_note_reminders': '4 FKs to existing tables not created (O3); `noteId` nullable; `privateNoteId` added with FK → `private_profile_notes` (new → new); CHECK `num_nonnulls("noteId","privateNoteId") = 1`',
    'profile_note_reminder_events': 'FK `reminderId` → `profile_note_reminders` kept (new → new)',
    'role_permission_changes': 'unchanged',
}

# ---------------------------------------------------------------------------
# Tables designed in revisions 1 and 2 (no SQL exists; designs only).
# (column, type-with-nullability)
# ---------------------------------------------------------------------------
DESIGNED_TABLES = {
    # §4.5 private profile notes (AO-D14)
    'private_profile_notes': ('rev. 1', '102 §4.5', [
        ('id', 'text NOT NULL (PK)'), ('tenantId', 'text NOT NULL'), ('ownerType', "text NOT NULL CHECK IN ('EMPLOYEE','APPLICANT','CANDIDATE')"),
        ('ownerId', 'text NOT NULL'), ('authorId', 'text NOT NULL'), ('visibility', "text NOT NULL CHECK IN ('AUTHOR','AUTHOR_AND_TENANT_ADMINS')"),
        ('text', 'text NOT NULL'), ('category', 'text'), ('priority', 'text'), ('status', 'text'),
        ('sourceType', "text NOT NULL CHECK IN ('PROFILE','WORKFLOW_STAGE')"), ('workflowProgressId', 'text'), ('workflowStageId', 'text'),
        ('workflowStageName', 'text'), ('sourceStageNoteId', 'text'), ('createdAt', 'timestamptz(6) NOT NULL'),
        ('updatedAt', 'timestamptz(6) NOT NULL'), ('deletedAt', 'timestamptz(6)'), ('deletedById', 'text')]),
    'private_profile_note_attachments': ('rev. 1', '102 §4.5', [
        ('id', 'text NOT NULL (PK)'), ('noteId', 'text NOT NULL'), ('tenantId', 'text NOT NULL'), ('storageKey', 'text NOT NULL'),
        ('fileName', 'text NOT NULL'), ('mimeType', 'text NOT NULL'), ('size', 'integer NOT NULL'), ('sha256', 'text NOT NULL'),
        ('createdAt', 'timestamptz(6) NOT NULL'), ('createdById', 'text NOT NULL'), ('deletedAt', 'timestamptz(6)'), ('deletedById', 'text')]),
    'private_profile_note_events': ('rev. 1', '102 §4.5', [
        ('id', 'text NOT NULL (PK)'), ('noteId', 'text NOT NULL'), ('tenantId', 'text NOT NULL'), ('action', 'text NOT NULL'),
        ('actorId', 'text NOT NULL'), ('at', 'timestamptz(6) NOT NULL'), ('publishedProfileNoteId', 'text')]),
    # §4.6 termination link (AO-D8)
    'employment_contract_termination_links': ('rev. 1', '102 §4.6', [
        ('id', 'uuid NOT NULL DEFAULT gen_random_uuid() (PK)'), ('contractId', 'uuid NOT NULL'), ('documentId', 'text NOT NULL'),
        ('tenantId', 'text NOT NULL'), ('linkedById', 'text NOT NULL'), ('linkedAt', 'timestamptz(6) NOT NULL'),
        ('unlinkedAt', 'timestamptz(6)'), ('unlinkedById', 'text'), ('documentTypeNameSnapshot', 'text'),
        ('documentSha256Snapshot', 'text'), ('documentCreatedAtSnapshot', 'timestamptz(6)')]),
    # §4.7 deferred e-mail (AO-D15 b)
    'notification_email_deferrals': ('rev. 1', '102 §4.7', [
        ('id', 'uuid NOT NULL DEFAULT gen_random_uuid() (PK)'), ('tenantId', 'text'), ('userId', 'text NOT NULL'), ('email', 'text NOT NULL'),
        ('name', 'text'), ('locale', 'text'), ('eventType', 'text NOT NULL'), ('eventClass', 'text'), ('title', 'text NOT NULL'),
        ('message', 'text NOT NULL'), ('params', 'jsonb'), ('relatedEntity', 'text'), ('relatedEntityId', 'text'), ('documentId', 'text'),
        ('notBefore', 'timestamptz(6) NOT NULL'), ('reason', 'text NOT NULL'), ('createdAt', 'timestamptz(6) NOT NULL'),
        ('releasedAt', 'timestamptz(6)'), ('outboxId', 'uuid'), ('cancelledAt', 'timestamptz(6)')]),
    # §12 vehicle notifications (AO-D4 b)
    'vehicle_notifications': ('rev. 1', '102 §12', [
        ('id', 'text NOT NULL (PK)'), ('tenantId', 'text NOT NULL'), ('vehicleId', 'text NOT NULL'), ('recipientUserId', 'text NOT NULL'),
        ('eventCode', 'text NOT NULL'), ('title', 'text NOT NULL'), ('message', 'text NOT NULL'), ('priority', 'integer'),
        ('dedupeKey', 'text NOT NULL'), ('readAt', 'timestamptz(6)'), ('createdAt', 'timestamptz(6) NOT NULL')]),
    # §9 extension payroll locks (activation-gated, §16.6)
    'attendance_period_locks': ('rev. 1 (rev. 2: release instead of delete)', '102 §9.2', [
        ('id', 'text NOT NULL (PK)'), ('scope', "text NOT NULL CHECK IN ('TENANT','EMPLOYEE')"), ('tenantId', 'text NOT NULL'),
        ('employeeId', 'text'), ('year', 'integer NOT NULL'), ('month', 'integer NOT NULL'), ('lockedById', 'text'),
        ('lockedAt', 'timestamptz(6) NOT NULL'), ('reason', 'text'), ('releasedAt', 'timestamptz(6)'), ('releasedById', 'text'),
        ('createdAt', 'timestamptz(6) NOT NULL')]),
    'attendance_period_lock_events': ('rev. 1', '102 §9.2', [
        ('id', 'text NOT NULL (PK)'), ('lockId', 'text NOT NULL'), ('action', "text NOT NULL CHECK IN ('LOCK','RELEASE')"),
        ('actorId', 'text'), ('at', 'timestamptz(6) NOT NULL'), ('reason', 'text')]),
    # §5.1 migration history (AO-D2 b)
    'release_migration_history': ('rev. 1', '102 §5.1', [
        ('id', 'text NOT NULL (PK)'), ('releaseId', 'text NOT NULL'), ('migrationName', 'text NOT NULL UNIQUE'), ('sqlSha256', 'text NOT NULL'),
        ('specSha256', 'text NOT NULL'), ('gateEvidenceSha256', 'text NOT NULL'), ('executedBy', 'text NOT NULL'),
        ('startedAt', 'timestamptz(6) NOT NULL'), ('finishedAt', 'timestamptz(6)'), ('status', "text NOT NULL CHECK IN ('APPLIED','FAILED')"),
        ('statementCount', 'integer NOT NULL')]),
    # §16 protected compatibility rollback architecture (revision 2)
    'release_compatibility_epochs': ('rev. 2', '102 §16.5', [
        ('epoch', 'text NOT NULL (PK)'), ('schemaReleaseId', 'text NOT NULL'), ('approvedBuildRevisions', 'text[] NOT NULL'),
        ('buildKinds', "text[] NOT NULL"), ('manifestSha256', 'text NOT NULL'), ('approvedAt', 'timestamptz(6) NOT NULL'),
        ('approvedBy', 'text NOT NULL')]),
    'release_control_events': ('rev. 2', '102 §16.5', [
        ('id', 'text NOT NULL (PK)'), ('epoch', 'text NOT NULL'), ('action', 'text NOT NULL'), ('actor', 'text NOT NULL'),
        ('at', 'timestamptz(6) NOT NULL'), ('evidenceSha256', 'text'), ('detail', 'jsonb')]),
    'application_instances': ('rev. 2', '102 §16.5', [
        ('instanceId', 'uuid NOT NULL (PK)'), ('epoch', 'text NOT NULL'), ('buildRevision', 'text NOT NULL'),
        ('buildKind', "text NOT NULL CHECK IN ('NEW','CRB')"), ('applicationName', 'text NOT NULL'),
        ('startedAt', 'timestamptz(6) NOT NULL'), ('lastSeenAt', 'timestamptz(6) NOT NULL'), ('stoppedAt', 'timestamptz(6)')]),
}

# ---------------------------------------------------------------------------
# Parent tables: legacy update paths that matter for references and
# authorization (doc 102 §0.6, §0.9). Hard-delete call sites are computed by
# the generator from git (1a0280f and the RC).
# ---------------------------------------------------------------------------
PARENT_UPDATES = {
    'tenants': '`id` never changes; settings only',
    'users': '`id` never changes; status, `agencyId`, memberships and roles change (permission revocation)',
    'employees': '`tenantId` / `agencyId` (transfer), `deletedAt` (soft delete / restore), status (contract sweep); hard delete cascades `attendance_records`',
    'applicants': '`tenantId` / `agencyId`, `deletedAt`; conversion to employee',
    'documents': '1a0280f `PATCH /documents/:id` can rewrite `entityType`, `entityId`, `tenantId`, `deletedAt` (SEC-02, L-16); archive; start-up phantom-photo DELETE (S-9)',
    'document_types': 'name, settings; hard delete after its documents',
    'job_ads': 'status, content; hard delete',
    'job_types': 'name; soft and hard delete',
    'stage_templates': 'content; no delete path',
    'profile_notes': 'text, category, status, `deletedAt` by any caller who reaches the entity (L-2)',
    'employment_contracts': '`documentId`, status, dates (contract sweep at boot); no delete path',
    'notification_email_outbox': 'status / attempt transitions by the e-mail worker',
    'vehicles': 'all profile fields, `tenantId` / `agencyId`, `deletedAt`',
    'candidate_stage_notes': '`deletedAt` (soft delete by any caller, no author check); hard delete by cascade (assignment removal, applicant hard delete, cleanup)',
    'candidate_stage_progress': 'stage moves; hard delete by cascade from the assignment',
    'candidate_workflow_assignments': 'removal (hard delete, cascades progress and stage notes)',
    'workflow_stages': 'name, settings; hard delete',
    'roles': 'name, permissions (role-permission changes)',
    'permissions': 'permission sync',
}
PARENT_TENANT_SOURCE = {
    'tenants': 'itself', 'users': 'membership rows', 'employees': '`tenantId`, else agency tenant', 'applicants': '`tenantId`, else agency tenant',
    'documents': 'owner entity (owner-authoritative)', 'vehicles': '`tenantId`, else agency tenant', 'profile_notes': 'owner entity',
    'employment_contracts': 'employee', 'job_ads': '`tenantId`', 'notification_email_outbox': '`tenantId`',
}

# ---------------------------------------------------------------------------
# The final relationship inventory.
# kind: N→N new→new · N→E new→existing · E+→N new column of an existing table → new table · E+→E new column of an existing table → existing table
# mech: FK (database, new tables only) · O3 · O3-poly (polymorphic) · O3-actor (actor id of the authenticated caller)
# rev1: the revision 1 disposition, for the correction matrix
# tenant: authoritative tenant source used for authorization of the child row
# tests: doc 102 §14.3
# ---------------------------------------------------------------------------
def R(child, col, parent, pcol='id', kind='N→E', mech='O3', rev1='O3', tenant='row `tenantId`', tests='T-18, T-22', note=''):
    return dict(child=child, col=col, parent=parent, pcol=pcol, kind=kind, mech=mech, rev1=rev1, tenant=tenant, tests=tests, note=note)

ACT = dict(mech='O3-actor', tests='T-22')
RELATIONSHIPS = [
    # appointments (twp6_4)
    R('appointments', 'tenantId', 'tenants', rev1='**FK kept** (original 4)', tenant='itself (immutable)'),
    R('appointments', 'applicantId', 'applicants', tests='T-18, T-22, T-23'),
    R('appointments', 'employeeId', 'employees', tests='T-18, T-22, T-23'),
    R('appointments', 'responsibleUserId', 'users', tenant='row `tenantId`; responsible user must be a member at write'),
    R('appointments', 'createdById', 'users', **ACT),
    R('appointments', 'updatedById', 'users', rev1='not assessed', **ACT),
    R('appointments', 'completedById', 'users', rev1='not assessed', **ACT),
    R('appointments', 'cancelledById', 'users', rev1='not assessed', **ACT),
    R('appointment_events', 'appointmentId', 'appointments', kind='N→N', mech='FK', rev1='FK (new → new)', tenant='parent appointment (immutable)', tests='T-18'),
    R('appointment_events', 'actorId', 'users', rev1='not assessed', **ACT),
    # document procurement (tw005)
    R('document_procurements', 'tenantId', 'tenants', rev1='not assessed (no FK in SQL)', tenant='itself (immutable)'),
    R('document_procurements', 'ownerType/ownerId', 'applicants | employees', mech='O3-poly', rev1='not assessed', tests='T-18, T-22, T-23'),
    R('document_procurements', 'documentTypeId', 'document_types', note='name snapshot'),
    R('document_procurements', 'createdById', 'users', rev1='not assessed', **ACT),
    R('document_procurements', 'updatedById', 'users', rev1='not assessed', **ACT),
    # document requirement refs (twp6_2)
    R('document_requirement_refs', 'sourceKind/sourceId', 'job_types | job_ads | stage_templates', mech='O3-poly', rev1='not assessed', tenant='source row (job ad tenant; job types and templates are global)', note='CHECK ties `sourceId` to the typed column'),
    R('document_requirement_refs', 'jobTypeId', 'job_types', tenant='global configuration'),
    R('document_requirement_refs', 'jobAdId', 'job_ads', tenant='job ad `tenantId`'),
    R('document_requirement_refs', 'stageTemplateId', 'stage_templates', tenant='global configuration'),
    R('document_requirement_refs', 'documentTypeId', 'document_types', tenant='global configuration', note='`TYPE_DELETED` resolution + name snapshot'),
    R('document_requirement_refs', 'createdById', 'users', rev1='not assessed', **ACT),
    # financial batches (twp6_5)
    R('financial_batches', 'tenantId', 'tenants', rev1='**FK kept** (original 4)', tenant='itself (immutable)'),
    R('financial_batches', 'actorId', 'users', **ACT),
    R('financial_records', 'batchId', 'financial_batches', kind='E+→N', rev1='**FK kept** (rev. 1 addition: FK on an existing table)', tenant='record `tenantId` = batch `tenantId` at write', tests='T-14, T-18', note='no FK: an FK would add `RI_FKey_check_*` triggers to `financial_records`'),
    # notification reliability (tw021, twp6_1)
    R('notification_dedup_ledger', 'tenantKey', 'tenants', rev1='not assessed', tenant='itself (tenant id or the documented platform sentinel)', tests='T-17'),
    R('notification_dedup_ledger', 'recipientUserId', 'users', rev1='not assessed', tenant='recipient revalidated at send', tests='T-17'),
    R('notification_dedup_ledger', 'documentId', 'documents', rev1='not assessed', tenant='document owner at send', tests='T-17'),
    R('notification_digest_items', 'ledgerId', 'notification_dedup_ledger', kind='N→N', mech='FK', rev1='FK (rev. 1 text named the wrong parent: `notification_subject_ledger`)', tenant='row `tenantId`', tests='T-17'),
    R('notification_digest_items', 'runId', 'notification_digest_runs', kind='N→N', mech='FK', rev1='FK (new → new)', tenant='row `tenantId`', tests='T-17'),
    R('notification_digest_items', 'tenantId', 'tenants', rev1='not assessed', tenant='itself', tests='T-17'),
    R('notification_digest_items', 'recipientUserId', 'users', rev1='not assessed', tenant='recipient revalidated at send', tests='T-17'),
    R('notification_digest_items', 'documentId', 'documents', rev1='not assessed', tenant='document owner at send', tests='T-17'),
    R('notification_digest_items', 'outboxId', 'notification_email_outbox', rev1='not assessed', tenant='row `tenantId`', tests='T-17', note='text → uuid: compared as text; no FK possible'),
    R('notification_subject_ledger', 'tenantKey', 'tenants', rev1='not assessed', tenant='itself', tests='T-17'),
    R('notification_subject_ledger', 'recipientUserId', 'users', rev1='not assessed', tenant='recipient revalidated at send', tests='T-17'),
    R('notification_subject_ledger', 'subjectType/subjectId', 'employment_contracts | candidate_stage_progress | profile_note_reminders | appointments', mech='O3-poly', rev1='not assessed', tenant='subject row', tests='T-17', note='CONTRACT: uuid parent, compared as text'),
    R('notification_subject_ledger', 'outboxId', 'notification_email_outbox', rev1='not assessed', tenant='row `tenantKey`', tests='T-17', note='text → uuid: compared as text'),
    # note reminders (twp6_3)
    R('profile_note_reminders', 'noteId', 'profile_notes', rev1='**FK kept** (original 4)', tenant='row `tenantId` = note owner tenant at write', note='nullable in rev. 2 (XOR with `privateNoteId`)'),
    R('profile_note_reminders', 'privateNoteId', 'private_profile_notes', kind='N→N', mech='FK', rev1='FK (rev. 1 addition, new → new)', tenant='row `tenantId` = note `tenantId` (composite FK)', tests='T-13, T-18'),
    R('profile_note_reminders', 'tenantId', 'tenants', rev1='**FK kept** (original 4)', tenant='itself (immutable)'),
    R('profile_note_reminders', 'assigneeId', 'users', tenant='assignee must be a member at write'),
    R('profile_note_reminders', 'createdById', 'users', **ACT),
    R('profile_note_reminders', 'updatedById', 'users', rev1='not assessed', **ACT),
    R('profile_note_reminders', 'completedById', 'users', rev1='not assessed', **ACT),
    R('profile_note_reminders', 'cancelledById', 'users', rev1='not assessed', **ACT),
    R('profile_note_reminder_events', 'reminderId', 'profile_note_reminders', kind='N→N', mech='FK', rev1='FK (new → new)', tenant='parent reminder', tests='T-18'),
    R('profile_note_reminder_events', 'actorId', 'users', rev1='not assessed', **ACT),
    # role permission history (p7a_rbac_1)
    R('role_permission_changes', 'roleId', 'roles', rev1='not assessed', tenant='role scope (global roles: platform)', tests='T-22'),
    R('role_permission_changes', 'permissionId', 'permissions', rev1='not assessed', tenant='global catalogue', tests='T-22'),
    R('role_permission_changes', 'actorId', 'users', rev1='not assessed', **ACT),
    # private notes (rev. 1, §4.5)
    R('private_profile_notes', 'tenantId', 'tenants', rev1='**FK** (rev. 1 addition)', tenant='itself (immutable)', tests='T-13, T-18'),
    R('private_profile_notes', 'ownerType/ownerId', 'employees | applicants', mech='O3-poly', tenant='owner at write (CANDIDATE and APPLICANT → applicants); row `tenantId` afterwards', tests='T-13, T-18, T-23'),
    R('private_profile_notes', 'authorId', 'users', mech='O3-actor', tests='T-13'),
    R('private_profile_notes', 'workflowProgressId', 'candidate_stage_progress', rev1='not assessed', tests='T-13'),
    R('private_profile_notes', 'workflowStageId', 'workflow_stages', rev1='not assessed', tests='T-13'),
    R('private_profile_notes', 'sourceStageNoteId', 'candidate_stage_notes', rev1='not assessed', tests='T-13, T-24'),
    R('private_profile_notes', 'deletedById', 'users', rev1='not assessed', **ACT),
    R('private_profile_note_attachments', 'noteId', 'private_profile_notes', kind='N→N', mech='FK', rev1='FK (new → new)', tenant='composite FK (`noteId`, `tenantId`)', tests='T-13'),
    R('private_profile_note_attachments', 'tenantId', 'tenants', rev1='not assessed', tenant='itself = note tenant', tests='T-13'),
    R('private_profile_note_attachments', 'createdById', 'users', rev1='not assessed', **ACT),
    R('private_profile_note_attachments', 'deletedById', 'users', rev1='not assessed', **ACT),
    R('private_profile_note_events', 'noteId', 'private_profile_notes', kind='N→N', mech='FK', rev1='FK (new → new)', tenant='composite FK (`noteId`, `tenantId`)', tests='T-13'),
    R('private_profile_note_events', 'tenantId', 'tenants', rev1='not assessed', tenant='itself = note tenant', tests='T-13'),
    R('private_profile_note_events', 'actorId', 'users', rev1='not assessed', **ACT),
    R('private_profile_note_events', 'publishedProfileNoteId', 'profile_notes', rev1='— (rev. 2: explicit publication)', tenant='same tenant as the private note', tests='T-13'),
    # termination link (rev. 1, §4.6)
    R('employment_contract_termination_links', 'contractId', 'employment_contracts', rev1='**FK** (rev. 1 addition)', tenant='contract → employee at write; row `tenantId` afterwards', tests='T-19', note='uuid ↔ uuid'),
    R('employment_contract_termination_links', 'documentId', 'documents', tenant='same employee and tenant as the contract at write', tests='T-19'),
    R('employment_contract_termination_links', 'tenantId', 'tenants', rev1='**FK** (rev. 1 addition)', tenant='itself (immutable)', tests='T-19'),
    R('employment_contract_termination_links', 'linkedById', 'users', **ACT),
    R('employment_contract_termination_links', 'unlinkedById', 'users', rev1='not assessed', **ACT),
    # deferrals (rev. 1, §4.7)
    R('notification_email_deferrals', 'tenantId', 'tenants', rev1='not assessed', tenant='itself', tests='T-17'),
    R('notification_email_deferrals', 'userId', 'users', rev1='not assessed', tenant='recipient revalidated at release', tests='T-17'),
    R('notification_email_deferrals', 'documentId', 'documents', rev1='not assessed', tenant='document owner at release', tests='T-17'),
    R('notification_email_deferrals', 'outboxId', 'notification_email_outbox', rev1='not assessed', tenant='row `tenantId`', tests='T-17', note='uuid ↔ uuid; set once at release'),
    # vehicle notifications (rev. 1, §12)
    R('vehicle_notifications', 'tenantId', 'tenants', rev1='not assessed', tenant='itself', tests='T-25'),
    R('vehicle_notifications', 'vehicleId', 'vehicles', rev1='not assessed', tenant='vehicle tenant at write', tests='T-25'),
    R('vehicle_notifications', 'recipientUserId', 'users', rev1='not assessed', tenant='recipient member of the tenant at write and at read', tests='T-25'),
    # extension payroll locks (rev. 1, §9)
    R('attendance_period_locks', 'tenantId', 'tenants', tenant='itself (authoritative owner tenant)', tests='T-14, T-15'),
    R('attendance_period_locks', 'employeeId', 'employees', tenant='employee tenant at write; row `tenantId` afterwards', tests='T-14, T-15'),
    R('attendance_period_locks', 'lockedById', 'users', **ACT),
    R('attendance_period_locks', 'releasedById', 'users', rev1='— (rev. 2: release instead of delete)', **ACT),
    R('attendance_period_lock_events', 'lockId', 'attendance_period_locks', kind='N→N', mech='FK', rev1='FK (new → new)', tenant='parent lock', tests='T-14'),
    R('attendance_period_lock_events', 'actorId', 'users', rev1='not assessed', **ACT),
    # release control (rev. 2, §16)
    R('release_control_events', 'epoch', 'release_compatibility_epochs', pcol='epoch', kind='N→N', mech='FK', rev1='— (rev. 2)', tenant='platform (no tenant)', tests='T-26'),
    R('application_instances', 'epoch', 'release_compatibility_epochs', pcol='epoch', kind='N→N', mech='FK', rev1='— (rev. 2)', tenant='platform (no tenant)', tests='T-26'),
    # new columns on existing tables that are references
    R('documents', 'notificationsMutedById', 'users', kind='E+→E', rev1='not assessed', mech='O3-actor', tenant='document owner tenant', tests='T-22'),
    R('notification_email_outbox', 'documentId', 'documents', kind='E+→E', rev1='not assessed', tenant='row `tenantId`', tests='T-17'),
    R('profile_notes', 'deletedById', 'users', kind='E+→E', rev1='not assessed', mech='O3-actor', tenant='note owner', tests='T-22'),
    R('profile_notes', 'sourceStageNoteId', 'candidate_stage_notes', kind='E+→E', rev1='not assessed', tenant='note owner', tests='T-24', note='UNIQUE index on the new column'),
    R('profile_notes', 'workflowAssignmentId', 'candidate_workflow_assignments', kind='E+→E', rev1='not assessed', tenant='assignment / workflow tenant (`note-attribution.ts`)', tests='T-24'),
    R('profile_notes', 'workflowProgressId', 'candidate_stage_progress', kind='E+→E', rev1='not assessed', tenant='note owner', tests='T-24'),
    R('profile_notes', 'workflowStageId', 'workflow_stages', kind='E+→E', rev1='not assessed', tenant='note owner', tests='T-24'),
    R('profile_notes', 'originalOwnerType/originalOwnerId', 'applicants | employees', kind='E+→E', mech='O3-poly', rev1='not assessed', tenant='note owner', tests='T-24'),
    R('profile_note_attachments', 'deletedById', 'users', kind='E+→E', rev1='not assessed', mech='O3-actor', tenant='note owner', tests='T-22'),
]

# Columns ending in Id/Key that are NOT references (with the reason).
NON_REFERENCES = {
    ('appointments', 'idempotencyKey'): 'client idempotency token',
    ('financial_batches', 'idempotencyKey'): 'client idempotency token',
    ('notification_digest_runs', 'slotKey'): 'schedule slot identifier',
    ('document_requirement_refs', 'unresolvedKey'): 'normalized legacy text of an unresolved requirement',
    ('role_permission_changes', 'changeSetId'): 'grouping identifier of one change set (no table)',
    ('notification_email_outbox', 'claimToken'): 'worker lease token',
    ('vehicle_notifications', 'dedupeKey'): 'deduplication key',
    ('application_instances', 'instanceId'): 'primary key',
    ('release_migration_history', 'releaseId'): 'release label (no table)',
    ('release_compatibility_epochs', 'schemaReleaseId'): 'release label (no table)',
    ('release_compatibility_epochs', 'epoch'): 'primary key of the table itself (referenced by FK rows of `release_control_events` and `application_instances`)',
    ('financial_batches', 'transactionType'): 'value of the existing finance transaction-type code list, copied as text (as in `financial_records.transactionType`); not a key',
    ('private_profile_note_attachments', 'storageKey'): 'object key in the isolated private storage prefix (§4.5); not a database reference',
    ('notification_email_deferrals', 'relatedEntityId'): 'opaque copy of the `notification_email_outbox.relatedEntity`/`relatedEntityId` payload (display context only); never dereferenced for authorization',
}
# Reference columns that are covered by a polymorphic row.
POLY_PARTS = {
    ('document_procurements', 'ownerType'), ('document_procurements', 'ownerId'),
    ('document_requirement_refs', 'sourceKind'), ('document_requirement_refs', 'sourceId'),
    ('notification_subject_ledger', 'subjectType'), ('notification_subject_ledger', 'subjectId'),
    ('private_profile_notes', 'ownerType'), ('private_profile_notes', 'ownerId'),
    ('profile_notes', 'originalOwnerType'), ('profile_notes', 'originalOwnerId'),
}
# Foreign keys in the 14 migrations' SQL that the revised design withdraws
# together with their column (not part of the inventory).
WITHDRAWN_SQL_FKS = {('employment_contracts', 'terminationDocumentId', 'documents'): 'column withdrawn (rev. 1); link table `employment_contract_termination_links` (§4.6)'}
