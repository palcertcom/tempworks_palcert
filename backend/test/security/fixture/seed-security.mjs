// Deterministic two-tenant security seed (synthetic data only).
//
// Runs AFTER the canonical seed (roles, permissions, owner tenant, platform
// admin) and does NOT depend on the dummy-data seed (scripts/seed). Every id is
// derived from a label with detId(), so records can be named in tests and the
// fixture is identical on every build. All e-mail addresses use the reserved
// `.test` TLD; all names are fictitious; files contain placeholder text only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SERVER_CWD, IDS_FILE, backendRequire, detId } from '../lib/paths.mjs';
import { assertSafeDatabaseUrl } from '../lib/safety.mjs';

export const SSRF_CANARY_PORT = Number(process.env.SECFIX_CANARY_PORT || 39124);
export const OUTSIDE_CANARY = 'SECFIX-OUTSIDE-STORAGE-ROOT-CANARY';
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1); // fixed reference date for deterministic dates

export async function seedSecurityFixture(url, creds) {
  assertSafeDatabaseUrl(url, { expect: 'main' });
  const { Pool } = backendRequire('pg');
  const { PrismaPg } = backendRequire('@prisma/adapter-pg');
  const { PrismaClient } = backendRequire('@prisma/client');
  const bcrypt = backendRequire('bcryptjs');
  const pool = new Pool({ connectionString: url });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const ids = {};
  const counts = {};
  const id = (label) => (ids[label] = detId(label));
  const bump = (k, n = 1) => { counts[k] = (counts[k] || 0) + n; };

  try {
    const roles = Object.fromEntries((await prisma.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name, r.id]));
    for (const r of ['System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Agency Manager', 'Agency User', 'Finance', 'Read Only']) {
      if (!roles[r]) throw new Error(`canonical seed role "${r}" missing`);
    }
    const docType = await prisma.documentType.findFirst({ where: { name: 'Passport' } });
    if (!docType) throw new Error('canonical seed document type "Passport" missing');
    ids.DOCTYPE_PASSPORT = docType.id;
    const admin = await prisma.user.findUnique({ where: { email: creds.SECFIX_ADMIN_EMAIL } });
    if (!admin) throw new Error('canonical seed platform admin missing');
    ids.U_PLATFORM = admin.id;
    ids.T_OWNER = admin.agencyId;

    // ── Tenants and agencies ───────────────────────────────────────────────
    const tenants = { A: 'sec-tenant-a', B: 'sec-tenant-b' };
    for (const [k, slug] of Object.entries(tenants)) {
      await prisma.tenant.create({ data: { id: id(`T_${k}`), slug, name: `Secfix Tenant ${k}` } });
      bump('tenants');
    }
    const agency = async (label, tenant, name, isDefault) => {
      await prisma.agency.create({ data: {
        id: id(label), name, country: 'Testland', contactPerson: 'Fixture Contact',
        email: `${label.toLowerCase()}@secfix.test`, phone: '+000 0000 0000', tenantId: ids[`T_${tenant}`], isDefault,
      } });
      bump('agencies');
    };
    await agency('AG_A1', 'A', 'Secfix Agency A1 (tenant A home)', true);
    await agency('AG_A2', 'A', 'Secfix Agency A2 (tenant A partner agency)', false);
    await agency('AG_B1', 'B', 'Secfix Agency B1 (tenant B home)', true);

    // ── Users ──────────────────────────────────────────────────────────────
    const pwHash = await bcrypt.hash(creds.SECFIX_USER_PASSWORD, 10);
    const users = [
      // label,        role,                agency,  memberships (tenant:status), extra
      ['U_A_HR',        'HR Manager',         'AG_A1', ['A:ACTIVE']],
      ['U_A_RECRUITER', 'Recruiter',          'AG_A1', ['A:ACTIVE']],
      ['U_A_READONLY',  'Read Only',          'AG_A1', ['A:ACTIVE']],
      ['U_A_COMPLIANCE','Compliance Officer', 'AG_A1', ['A:ACTIVE']],
      ['U_A_FINANCE',   'Finance',            'AG_A1', ['A:ACTIVE']],
      ['U_A_SYSADMIN',  'System Admin',       'AG_A1', ['A:ACTIVE']],   // role NAME only — no PlatformAdmin row
      ['U_A_AGENCY',    'Agency Manager',     'AG_A2', ['A:ACTIVE']],   // partner-agency (external actor) user
      ['U_MULTI',       'HR Manager',         'AG_A1', ['A:ACTIVE', 'B:ACTIVE']],
      ['U_REVOKE',      'HR Manager',         'AG_A1', ['A:ACTIVE', 'B:ACTIVE']], // B membership is revoked during a test
      ['U_2FA',         'HR Manager',         'AG_A1', ['A:ACTIVE', 'B:ACTIVE'], { twoFactorEnabled: true }],
      ['U_B_HR',        'HR Manager',         'AG_B1', ['B:ACTIVE']],
      ['U_B_RECRUITER', 'Recruiter',          'AG_B1', ['B:ACTIVE']],
      ['U_B_SYSADMIN',  'System Admin',       'AG_B1', ['B:ACTIVE']],
      ['U_A_NOMEMBER',  'HR Manager',         'AG_A1', ['B:REMOVED']],  // home agency in A, only a REMOVED membership in B
    ];
    ids.EMAIL = {};
    for (const [label, role, ag, memberships, extra = {}] of users) {
      const email = `${label.toLowerCase().replace(/_/g, '.')}@secfix.test`;
      ids.EMAIL[label] = email;
      await prisma.user.create({ data: {
        id: id(label), email, passwordHash: pwHash, firstName: 'Fixture', lastName: label,
        roleId: roles[role], agencyId: ids[ag], status: 'ACTIVE', ...extra,
      } });
      bump('users');
      for (const m of memberships) {
        const [t, status] = m.split(':');
        await prisma.tenantMembership.create({ data: {
          id: id(`TM_${label}_${t}`), userId: ids[label], tenantId: ids[`T_${t}`], status, joinedAt: new Date(NOW - 30 * DAY),
        } });
        bump('tenantMemberships');
      }
    }
    ids.EMAIL.U_PLATFORM = creds.SECFIX_ADMIN_EMAIL;

    // ── Employees (shared surname token "Secfixson" so searches span tenants)
    const employee = async (label, tenant, ag, extra = {}) => {
      await prisma.employee.create({ data: {
        id: id(label), firstName: label.replace(/_/g, ''), lastName: 'Secfixson', email: `${label.toLowerCase()}@secfix.test`,
        phone: '+000 0000 0001', nationality: 'Testland', dateOfBirth: new Date(Date.UTC(1990, 0, 1)),
        addressLine1: '1 Fixture Street', city: 'Fixture City', country: 'Testland', postalCode: '00000',
        status: 'ACTIVE', agencyId: ag ? ids[ag] : null, tenantId: tenant ? ids[`T_${tenant}`] : null, ...extra,
      } });
      bump('employees');
    };
    await employee('E_A1', 'A', 'AG_A1');
    await employee('E_A2', 'A', 'AG_A1', { licenseNumber: 'SECFIX-DL-A2', licenseCategory: 'C' });
    await employee('E_A3', 'A', 'AG_A2');                      // belongs to the partner agency
    await employee('E_A4', 'A', 'AG_A1');                      // granted to AG_A2 (canView)
    await employee('E_A5', 'A', 'AG_A1');                      // grant to AG_A2 with canView=false
    await employee('E_B1', 'B', 'AG_B1');
    await employee('E_B2', 'B', 'AG_B1', { licenseNumber: 'SECFIX-DL-B2', licenseCategory: 'C' });
    await employee('E_B3', 'B', 'AG_B1');                      // mutation victim
    await employee('E_NULL', null, null);                      // legacy NULL-tenant record

    await prisma.employeeAgencyAccess.create({ data: { id: id('EAA_A4_A2'), employeeId: ids.E_A4, agencyId: ids.AG_A2, canView: true, canEdit: false, grantedById: ids.U_A_HR } });
    await prisma.employeeAgencyAccess.create({ data: { id: id('EAA_A5_A2'), employeeId: ids.E_A5, agencyId: ids.AG_A2, canView: false, canEdit: false, grantedById: ids.U_A_HR } });
    bump('employeeAgencyAccess', 2);

    // ── Applicants (leads and candidates)
    const applicant = async (label, tenant, ag, tier) => {
      await prisma.applicant.create({ data: {
        id: id(label), tier, firstName: label.replace(/_/g, ''), lastName: 'Secfixson', email: `${label.toLowerCase()}@secfix.test`,
        phone: '+000 0000 0002', agencyId: ag ? ids[ag] : null, tenantId: tenant ? ids[`T_${tenant}`] : null,
      } });
      bump('applicants');
    };
    await applicant('AP_A_LEAD', 'A', 'AG_A1', 'LEAD');
    await applicant('AP_A_CAND', 'A', 'AG_A1', 'CANDIDATE');
    await applicant('AP_A_CAND2', 'A', 'AG_A1', 'CANDIDATE');
    await applicant('AP_A_CAND3', 'A', 'AG_A1', 'CANDIDATE'); // unassigned (assignment tests)
    await applicant('AP_A_CAND4', 'A', 'AG_A1', 'CANDIDATE');
    await applicant('AP_B_LEAD', 'B', 'AG_B1', 'LEAD');
    await applicant('AP_B_CAND', 'B', 'AG_B1', 'CANDIDATE');
    await applicant('AP_B_CAND2', 'B', 'AG_B1', 'CANDIDATE');
    await applicant('AP_B_CAND3', 'B', 'AG_B1', 'CANDIDATE'); // unassigned (cross-tenant assignment probe)
    await applicant('AP_B_CAND4', 'B', 'AG_B1', 'CANDIDATE');
    await applicant('AP_NULL', null, null, 'CANDIDATE');

    // ── Documents + placeholder files
    const uploads = join(SERVER_CWD, 'uploads', 'secfix');
    mkdirSync(uploads, { recursive: true });
    writeFileSync(join(SERVER_CWD, 'secfix-outside-canary.txt'), `${OUTSIDE_CANARY}\n`);
    const document = async (label, { tenant, owner, ownerType = 'EMPLOYEE', expiresInDays = 200, fileUrl, ...extra }) => {
      const file = `${label.toLowerCase()}.pdf`;
      if (!fileUrl) writeFileSync(join(uploads, file), `%PDF-1.4\n% secfix synthetic placeholder ${label}\n%%EOF\n`);
      await prisma.document.create({ data: {
        id: id(label), name: `SECFIX ${label}`, documentTypeId: docType.id, entityType: ownerType, entityId: ids[owner],
        fileUrl: fileUrl || `/uploads/secfix/${file}`, mimeType: 'application/pdf', fileSize: 64,
        issueDate: new Date(NOW - 365 * DAY), expiryDate: new Date(NOW + expiresInDays * DAY), uploadedById: tenant === 'B' ? ids.U_B_HR : ids.U_A_HR,
        tenantId: tenant ? ids[`T_${tenant}`] : null, ...extra,
      } });
      bump('documents');
    };
    await document('D_A1', { tenant: 'A', owner: 'E_A1' });
    await document('D_A_CAND', { tenant: 'A', owner: 'AP_A_CAND', ownerType: 'APPLICANT' });
    await document('D_A_EXP', { tenant: 'A', owner: 'E_A2', expiresInDays: 10 });
    await document('D_B1', { tenant: 'B', owner: 'E_B1' });
    await document('D_B_CAND', { tenant: 'B', owner: 'AP_B_CAND', ownerType: 'APPLICANT' });
    await document('D_B_EXP', { tenant: 'B', owner: 'E_B2', expiresInDays: 10 });
    for (const v of ['PATCH', 'META', 'VERIFY', 'RENEW', 'ARCHIVE', 'UNARCHIVE', 'DELETE']) {
      const archived = v === 'UNARCHIVE' ? { archivedAt: new Date(NOW - DAY), archivedBy: ids.U_A_HR } : {};
      await document(`D_A_V_${v}`, { tenant: 'A', owner: 'E_A1', ...archived });
      await document(`D_B_V_${v}`, { tenant: 'B', owner: 'E_B3', ...(v === 'UNARCHIVE' ? { archivedAt: new Date(NOW - DAY), archivedBy: ids.U_B_HR } : {}) });
    }
    // Deliberately mismatched metadata: documents.tenantId disagrees with the owner's tenant.
    await document('D_MISMATCH_TA_OWNER_B', { tenant: 'A', owner: 'E_B1' });
    await document('D_MISMATCH_TB_OWNER_A', { tenant: 'B', owner: 'E_A1' });
    await document('D_NULL', { tenant: null, owner: 'E_NULL' });
    // Recycle bin (soft-deleted)
    for (const t of ['A', 'B']) {
      await document(`D_${t}_DELETED`, { tenant: t, owner: t === 'A' ? 'E_A1' : 'E_B1', deletedAt: new Date(NOW - DAY), deletedBy: ids[`U_${t}_HR`], deletionReason: 'secfix recycle-bin fixture' });
      await document(`D_${t}_RB_RESTORE`, { tenant: t, owner: t === 'A' ? 'E_A1' : 'E_B1', deletedAt: new Date(NOW - DAY), deletedBy: ids[`U_${t}_HR`] });
      await document(`D_${t}_RB_HARD`, { tenant: t, owner: t === 'A' ? 'E_A1' : 'E_B1', deletedAt: new Date(NOW - DAY), deletedBy: ids[`U_${t}_HR`] });
    }
    await document('D_A_LIVE_HARD', { tenant: 'A', owner: 'E_A1' }); // live (not deleted) — hard-delete must refuse
    // Storage-path probes (stored path values; see SEC-02 (iii))
    await document('D_A_TRAVERSAL', { tenant: 'A', owner: 'E_A1', fileUrl: '/uploads/../secfix-outside-canary.txt' });
    await document('D_A_SSRF', { tenant: 'A', owner: 'E_A1', fileUrl: `http://127.0.0.1:${SSRF_CANARY_PORT}/secfix-ssrf-canary.pdf` });

    // ── Contracts
    await prisma.employmentContract.create({ data: { id: id('C_A1'), employeeId: ids.E_A1, startDate: new Date(NOW - 90 * DAY), documentId: ids.D_A1, tenantId: ids.T_A, createdById: ids.U_A_HR } });
    await prisma.employmentContract.create({ data: { id: id('C_B1'), employeeId: ids.E_B1, startDate: new Date(NOW - 90 * DAY), documentId: ids.D_B1, tenantId: ids.T_B, createdById: ids.U_B_HR } });
    bump('contracts', 2);

    // ── Workflows, stages, assignments, progress, notes
    const workflow = async (label, tenant, owner) => {
      await prisma.workflow.create({ data: { id: id(label), name: `SECFIX ${label}`, tenantId: tenant ? ids[`T_${tenant}`] : null, createdById: owner ? ids[owner] : null } });
      await prisma.workflowStage.create({ data: { id: id(`${label}_S1`), workflowId: ids[label], name: 'Screening', order: 1, requiresApproval: true } });
      await prisma.workflowStage.create({ data: { id: id(`${label}_S2`), workflowId: ids[label], name: 'Placement', order: 2, isFinal: true } });
      bump('workflows'); bump('workflowStages', 2);
    };
    await workflow('WF_A', 'A', 'U_A_HR');
    await workflow('WF_B', 'B', 'U_B_HR');
    await workflow('WF_GLOBAL', null, null); // NULL-tenant template (visibility is BD-06)
    // Workflows whose first stage needs NO approval, so an advance request is
    // decided by access control alone (not by the approval guard).
    for (const t of ['A', 'B']) {
      await workflow(`WF_${t}_FREE`, t, `U_${t}_HR`);
      await prisma.workflowStage.update({ where: { id: ids[`WF_${t}_FREE_S1`] }, data: { requiresApproval: false } });
    }
    await prisma.workflowStageUser.create({ data: { stageId: ids.WF_A_S1, userId: ids.U_A_HR } });
    await prisma.workflowStageUser.create({ data: { stageId: ids.WF_B_S1, userId: ids.U_B_HR } });
    const assignment = async (label, cand, wf, tenant, by) => {
      await prisma.candidateWorkflowAssignment.create({ data: { id: id(label), candidateId: ids[cand], workflowId: ids[wf], tenantId: ids[`T_${tenant}`], assignedById: ids[by] } });
      await prisma.candidateStageProgress.create({ data: { id: id(`${label}_P1`), assignmentId: ids[label], stageId: ids[`${wf}_S1`], status: 'IN_PROGRESS' } });
      await prisma.candidateStageNote.create({ data: { id: id(`${label}_N1`), progressId: ids[`${label}_P1`], content: `secfix note ${label}`, authorId: ids[by] } });
      await prisma.candidateStageNote.create({ data: { id: id(`${label}_N2`), progressId: ids[`${label}_P1`], content: `secfix victim note ${label}`, authorId: ids[by] } });
      bump('assignments'); bump('stageProgress'); bump('stageNotes', 2);
    };
    await assignment('ASG_A', 'AP_A_CAND', 'WF_A', 'A', 'U_A_HR');
    await assignment('ASG_A2', 'AP_A_CAND2', 'WF_A', 'A', 'U_A_HR');
    await assignment('ASG_B', 'AP_B_CAND', 'WF_B', 'B', 'U_B_HR');
    await assignment('ASG_B2', 'AP_B_CAND2', 'WF_B', 'B', 'U_B_HR');
    await assignment('ASG_A_FREE', 'AP_A_CAND4', 'WF_A_FREE', 'A', 'U_A_HR');
    await assignment('ASG_B_FREE', 'AP_B_CAND4', 'WF_B_FREE', 'B', 'U_B_HR');

    // ── Notifications (tenant-specific)
    const notification = async (label, user, tenant) => {
      await prisma.notification.create({ data: { id: id(label), userId: ids[user], title: `SECFIX ${label}`, message: 'synthetic fixture notification', tenantId: ids[`T_${tenant}`] } });
      bump('notifications');
    };
    await notification('N_A_HR', 'U_A_HR', 'A');
    await notification('N_B_HR', 'U_B_HR', 'B');
    await notification('N_B_HR_V_READ', 'U_B_HR', 'B');
    await notification('N_B_HR_V_DELETE', 'U_B_HR', 'B');

    // ── Attendance
    const attendance = async (label, emp, tenant, day) => {
      await prisma.attendanceRecord.create({ data: { id: id(label), employeeId: ids[emp], date: new Date(Date.UTC(2026, 10, day)), status: 'PRESENT', checkIn: '08:00', checkOut: '16:00', tenantId: ids[`T_${tenant}`] } });
      bump('attendance');
    };
    await attendance('AT_A1', 'E_A1', 'A', 2);
    await attendance('AT_B1', 'E_B1', 'B', 2);
    await attendance('AT_B_V', 'E_B3', 'B', 3);

    // ── Profile notes
    const profileNote = async (label, owner, tenant, by) => {
      await prisma.profileNote.create({ data: { id: id(label), ownerType: 'EMPLOYEE', ownerId: ids[owner], text: `secfix profile note ${label}`, tenantId: ids[`T_${tenant}`], createdById: ids[by] } });
      bump('profileNotes');
    };
    await profileNote('PN_A1', 'E_A1', 'A', 'U_A_HR');
    await profileNote('PN_A_V', 'E_A1', 'A', 'U_A_HR');
    await profileNote('PN_B1', 'E_B1', 'B', 'U_B_HR');
    await profileNote('PN_B_V', 'E_B1', 'B', 'U_B_HR');

    // ── Audit logs
    for (const [label, tenant, user] of [['AL_A1', 'A', 'U_A_HR'], ['AL_B1', 'B', 'U_B_HR'], ['AL_B_V', 'B', 'U_B_HR']]) {
      await prisma.auditLog.create({ data: { id: id(label), userId: ids[user], userEmail: ids.EMAIL[user], action: 'SECFIX_FIXTURE', entity: 'Employee', entityId: ids[tenant === 'A' ? 'E_A1' : 'E_B1'], tenantId: ids[`T_${tenant}`] } });
      bump('auditLogs');
    }

    // ── Compliance alerts
    for (const [label, tenant, emp, doc] of [['CA_A1', 'A', 'E_A1', 'D_A1'], ['CA_B1', 'B', 'E_B1', 'D_B1'], ['CA_B_V', 'B', 'E_B1', 'D_B1']]) {
      await prisma.complianceAlert.create({ data: { id: id(label), entityType: 'EMPLOYEE', entityId: ids[emp], documentId: ids[doc], alertType: 'DOCUMENT_EXPIRING', message: `secfix alert ${label}`, tenantId: ids[`T_${tenant}`] } });
      bump('complianceAlerts');
    }

    ids.__counts = counts;
    writeFileSync(IDS_FILE, JSON.stringify(ids, null, 2));
    return ids;
  } finally {
    await prisma.$disconnect();
    await pool.end().catch(() => {});
  }
}
