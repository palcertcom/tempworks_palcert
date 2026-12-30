import { fenced } from './fence';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma } from '@prisma/client';

// Use the AO client generated from application.prisma. Its membership table
// has no FK, so load both status values in one statement on the caller's
// own transaction. An orphan has no tenant and never passes either check.
import { AsyncLocalStorage } from 'node:async_hooks';
// Only the command implementation, inside its locked transaction, may use
// the corresponding UPDATE. The general AO allowlist stays unchanged.
type NamedWrite =
  | 'retry-purge'
  | 'destroy-workshops'
  | 'restore-workshops'
  | 'destroy-maintenance_types'
  | 'restore-maintenance_types'
  | 'destroy-maintenance_records'
  | 'restore-maintenance_records'
  | 'destroy-vehicle_documents'
  | 'restore-vehicle_documents'
  | 'destroy-vehicles'
  | 'restore-vehicles'
  | 'destroy-roles'
  | 'restore-roles'
  | 'destroy-job_types'
  | 'restore-job_types'
  | 'destroy-document_types'
  | 'restore-document_types'
  | 'destroy-job_ads'
  | 'restore-job_ads'
  | 'restore-financial_record_attachments'
  | 'destroy-financial_records'
  | 'restore-financial_records'
  | 'destroy-documents'
  | 'restore-documents'
  | 'destroy-agencies'
  | 'restore-agencies'
  | 'destroy-users'
  | 'restore-users'
  | 'destroy-notifications'
  | 'restore-notifications'
  | 'destroy-reports'
  | 'restore-reports'
  | 'destroy-applicants'
  | 'restore-applicants'
  | 'destroy-employees'
  | 'restore-employees'
  | 'finish-storage-purge'
  | 'archive-log'
  | 'delete-legacy-lock'
  | 'insert-legacy-lock'
  | 'release-digest'
  | 'lock-digest'
  | 'role-defaults'
  | 'announce'
  | 'new-user-number'
  | 'expire-reset'
  | 'expire-activation'
  | 'advance-user-number'
  | 'remove-admin'
  | 'remove-user-override'
  | 'audit-platform'
  | 'grant-admin'
  | 'user-override'
  | 'brand-tenant'
  | 'remove-draft'
  | 'edit-draft'
  | 'create-draft'
  | 'convert-appointments'
  | 'convert-applicant_financial_profiles'
  | 'convert-financial_records'
  | 'assign-agency'
  | 'end-agency'
  | 'review-delete-request'
  | 'new-delete-request'
  | 'end-employee-assignment'
  | 'employee-decision'
  | 'revise-decision'
  | 'decision'
  | 'change-requirement'
  | 'new-requirement'
  | 'change-assignee'
  | 'new-assignee'
  | 'change-member'
  | 'new-member'
  | 'change-step'
  | 'new-step'
  | 'change-flow'
  | 'new-flow'
  | 'agency-remove-override'
  | 'agency-override'
  | 'stage-change'
  | 'employee-agency-change'
  | 'employee-agency-revoke'
  | 'contract-create'
  | 'history-contract'
  | 'edit-alert'
  | 'new-profile'
  | 'edit-profile'
  | 'notification_preferences'
  | 'init-preferences'
  | 'vehicle_notifications'
  | 'notifications'
  | 'storage_purge_queue'
  | 'purge-document'
  | 'create-employee'
  | 'employee_stages'
  | 'employee_agency_access'
  | 'candidate_workflow_assignments'
  | 'create-applicant'
  | 'create-document'
  | 'identifier_sequences'
  | 'employees'
  | 'agencies'
  | 'applicants'
  | 'documents'
  | 'new-run'
  | 'next-run'
  | 'reminder-key'
  | 'new-item'
  | 'settle-item'
  | 'notification_email_outbox'
  | 'two_factor_challenges'
  | 'issue-challenge'
  | 'users'
  | 'audit_logs';
const ticket = new AsyncLocalStorage<{ table: NamedWrite; used: boolean }>();
export function namedWrite<T>(table: NamedWrite, work: () => Promise<T>) {
  return ticket.run({ table, used: false }, async () => await work());
}
class AuthorizedCommands extends Set<string> {
  override has(command: string) {
    const permit = ticket.getStore();
    if (!permit) return super.has(command);
    const expected: Record<NamedWrite, string> = {
      'retry-purge': 'UPDATE storage_purge_queue',
      'destroy-workshops': 'DELETE FROM workshops',
      'restore-workshops': 'UPDATE workshops',
      'destroy-maintenance_types': 'DELETE FROM maintenance_types',
      'restore-maintenance_types': 'UPDATE maintenance_types',
      'destroy-maintenance_records': 'DELETE FROM maintenance_records',
      'restore-maintenance_records': 'UPDATE maintenance_records',
      'destroy-vehicle_documents': 'DELETE FROM vehicle_documents',
      'restore-vehicle_documents': 'UPDATE vehicle_documents',
      'destroy-vehicles': 'DELETE FROM vehicles',
      'restore-vehicles': 'UPDATE vehicles',
      'destroy-roles': 'DELETE FROM roles',
      'restore-roles': 'UPDATE roles',
      'destroy-job_types': 'DELETE FROM job_types',
      'restore-job_types': 'UPDATE job_types',
      'destroy-document_types': 'DELETE FROM document_types',
      'restore-document_types': 'UPDATE document_types',
      'destroy-job_ads': 'DELETE FROM job_ads',
      'restore-job_ads': 'UPDATE job_ads',
      'restore-financial_record_attachments': 'UPDATE financial_record_attachments',
      'destroy-financial_records': 'DELETE FROM financial_records',
      'restore-financial_records': 'UPDATE financial_records',
      'destroy-documents': 'DELETE FROM documents',
      'restore-documents': 'UPDATE documents',
      'destroy-agencies': 'DELETE FROM agencies',
      'restore-agencies': 'UPDATE agencies',
      'destroy-users': 'DELETE FROM users',
      'restore-users': 'UPDATE users',
      'destroy-notifications': 'DELETE FROM notifications',
      'restore-notifications': 'UPDATE notifications',
      'destroy-reports': 'DELETE FROM reports',
      'restore-reports': 'UPDATE reports',
      'destroy-applicants': 'DELETE FROM applicants',
      'restore-applicants': 'UPDATE applicants',
      'destroy-employees': 'DELETE FROM employees',
      'restore-employees': 'UPDATE employees',
      'finish-storage-purge': 'DELETE FROM storage_purge_queue',
      'archive-log': 'UPDATE audit_logs',
      'delete-legacy-lock': 'DELETE FROM attendance_locked_periods',
      'insert-legacy-lock': 'INSERT INTO attendance_locked_periods',
      'release-digest': 'DELETE FROM system_settings',
      'lock-digest': 'INSERT INTO system_settings',
      'role-defaults': 'UPDATE roles',
      'announce': 'INSERT INTO notifications',
      'new-user-number': 'INSERT INTO user_number_sequences',
      'expire-reset': 'UPDATE password_reset_tokens',
      'expire-activation': 'UPDATE activation_tokens',
      'advance-user-number': 'UPDATE user_number_sequences',
      'remove-admin': 'DELETE FROM platform_admins',
      'remove-user-override': 'DELETE FROM agency_user_permissions',
      'audit-platform': 'INSERT INTO platform_audit_logs',
      'grant-admin': 'INSERT INTO platform_admins',
      'user-override': 'INSERT INTO agency_user_permissions',
      'brand-tenant': 'UPDATE tenants',
      'remove-draft': 'DELETE FROM application_drafts',
      'edit-draft': 'UPDATE application_drafts',
      'create-draft': 'INSERT INTO application_drafts',
      'convert-appointments': 'UPDATE appointments',
      'convert-applicant_financial_profiles': 'UPDATE applicant_financial_profiles',
      'convert-financial_records': 'UPDATE financial_records',
      'assign-agency': 'INSERT INTO applicant_agency_history',
      'end-agency': 'UPDATE applicant_agency_history',
      'review-delete-request': 'UPDATE candidate_delete_requests',
      'new-delete-request': 'INSERT INTO candidate_delete_requests',
      'end-employee-assignment': 'DELETE FROM employee_workflow_assignments',
      'employee-decision': 'INSERT INTO employee_stage_approvals',
      'revise-decision': 'UPDATE candidate_stage_approvals',
      'decision': 'INSERT INTO candidate_stage_approvals',
      'change-requirement': 'DELETE FROM workflow_stage_required_docs',
      'new-requirement': 'INSERT INTO workflow_stage_required_docs',
      'change-assignee': 'DELETE FROM workflow_stage_users',
      'new-assignee': 'INSERT INTO workflow_stage_users',
      'change-member': 'DELETE FROM workflow_access_users',
      'new-member': 'INSERT INTO workflow_access_users',
      'change-step': 'UPDATE workflow_stages',
      'new-step': 'INSERT INTO workflow_stages',
      'change-flow': 'UPDATE workflows',
      'new-flow': 'INSERT INTO workflows',
      'agency-remove-override': 'DELETE FROM agency_permission_overrides',
      'agency-override': 'INSERT INTO agency_permission_overrides',
      'stage-change': 'UPDATE employee_stages',
      'employee-agency-change': 'UPDATE employee_agency_access',
      'employee-agency-revoke': 'DELETE FROM employee_agency_access',
      'contract-create': 'INSERT INTO employment_contracts',
      'history-contract': 'UPDATE employment_contracts',
      'edit-alert': 'UPDATE compliance_alerts',
      'new-profile': 'INSERT INTO company_export_profiles',
      'edit-profile': 'UPDATE company_export_profiles',
      notification_preferences: 'UPDATE notification_preferences',
      'init-preferences': 'INSERT INTO notification_preferences',
      vehicle_notifications: 'UPDATE vehicle_notifications',
      notifications: 'UPDATE notifications',
      'create-employee': 'INSERT INTO employees',
      candidate_workflow_assignments: 'INSERT INTO candidate_workflow_assignments',
      'create-applicant': 'INSERT INTO applicants',
      'create-document': 'INSERT INTO documents',
      'issue-challenge': 'INSERT INTO two_factor_challenges',
      'purge-document': 'DELETE FROM documents',
      identifier_sequences: 'INSERT INTO identifier_sequences',
      audit_logs: 'INSERT INTO audit_logs',
      employee_stages: 'INSERT INTO employee_stages',
      employee_agency_access: 'INSERT INTO employee_agency_access',
      storage_purge_queue: 'INSERT INTO storage_purge_queue',
      users: 'UPDATE users',
      employees: 'UPDATE employees',
      agencies: 'UPDATE agencies',
      documents: 'UPDATE documents',
      applicants: 'UPDATE applicants',
      'new-run': 'INSERT INTO notification_digest_runs',
      'next-run': 'UPDATE notification_digest_runs',
      'reminder-key': 'INSERT INTO notification_dedup_ledger',
      'new-item': 'INSERT INTO notification_digest_items',
      'settle-item': 'UPDATE notification_digest_items',
      notification_email_outbox: 'UPDATE notification_email_outbox',
      two_factor_challenges: 'UPDATE two_factor_challenges',
    };
    if (permit.used || command !== expected[permit.table]) return false;
    permit.used = true;
    return true;
  }
}
const rawTables = new AuthorizedCommands([
  'INSERT INTO ao_catalog',
  'INSERT INTO ao_preferences',
  'INSERT INTO ao_contract_files',
  'INSERT INTO ao_reopenings',
  'INSERT INTO ao_agenda',
  'INSERT INTO ao_events',
  'INSERT INTO document_procurements',
  'INSERT INTO candidate_stage_progress',
  'INSERT INTO appointments',
  'INSERT INTO appointment_events',
  'UPDATE ao_catalog',
  'UPDATE ao_preferences',
  'UPDATE ao_agenda',
  'UPDATE document_procurements',
  'UPDATE candidate_stage_progress',
  'UPDATE candidate_workflow_assignments',
  'INSERT INTO profile_notes',
  'INSERT INTO private_profile_notes',
  'INSERT INTO private_profile_note_events',
  'UPDATE private_profile_notes',
  'UPDATE profile_notes',
  'INSERT INTO employment_contract_termination_links',
  'INSERT INTO vehicle_notifications',
  'INSERT INTO notification_email_deferrals',
  'INSERT INTO notification_email_outbox',
  'UPDATE notification_email_deferrals',
  'UPDATE employee_workflow_assignments',
  'DELETE FROM employee_stage_approvals',
  'DELETE FROM workflow_stage_users',
  'DELETE FROM workflow_stage_required_docs',
  'DELETE FROM workflow_stages',
]);
export function applicationClient(NativeClient: any, url: string, epoch: string) {
  const source = new URL(url);
  if (
    !/^postgres(ql)?:$/.test(source.protocol) ||
    source.search !== '?sslmode=disable' ||
    !source.port ||
    !/^[a-z0-9-]+$/.test(epoch) ||
    source.hostname !== '127.0.0.1' ||
    !/^\/ao_lab_(16|18)$/.test(source.pathname)
  )
    throw new Error('AO_DATABASE');
  return fencedClient(NativeClient, {
    connectionString: url,
    application_name: 'tw:' + epoch + ':pool',
    options: '-c timezone=UTC',
  });
}
export function fencedClient(NativeClient: any, connection: import('pg').PoolConfig) {
  const db = new NativeClient({ adapter: new PrismaPg(connection) });
  return withMemberships(fenced(db, rawTables));
}
export function withMemberships(db: any) {
  return db.$extends({
    client: {
      async $aoMemberships(this: any, key: { id: string } | { userId: string }) {
        const scope = 'id' in key ? Prisma.sql`m.id=${key.id}` : Prisma.sql`m."userId"=${key.userId}`;
        const rows = await this.$queryRaw(Prisma.sql`
      SELECT m.id,m."userId",m."tenantId",m.status::text,t.status::text AS "tenantStatus"
      FROM tenant_memberships m LEFT JOIN tenants t ON t.id=m."tenantId"
      WHERE ${scope} ORDER BY m."tenantId"`);
        return rows.map(({ tenantStatus, ...m }) => ({
          ...m,
          tenant: tenantStatus ? { status: tenantStatus } : null,
        }));
      },
    },
  });
}
