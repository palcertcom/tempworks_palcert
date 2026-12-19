// Deterministic two-tenant security seed (synthetic data only).
//
// Runs AFTER the canonical seed (roles, permissions, owner tenant, platform
// admin) and does NOT depend on the dummy-data seed (scripts/seed). Every id is
// derived from a label with detId(), so records can be named in tests and the
// fixture is identical on every build. All e-mail addresses use the reserved
// `.test` TLD; all names are fictitious; files contain placeholder text only.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SERVER_CWD, IDS_FILE, BACKEND_DIR, backendRequire, detId } from '../lib/paths.mjs';
import { assertSafeDatabaseUrl } from '../lib/safety.mjs';

export const SSRF_CANARY_PORT = Number(process.env.SECFIX_CANARY_PORT || 32124) // below the kernel ephemeral range (32768-60999): a client socket can never hold it (P7A E4);
export const OUTSIDE_CANARY = 'SECFIX-OUTSIDE-STORAGE-ROOT-CANARY';
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1); // fixed reference date for deterministic dates

// Phase 7A-RBAC Package E (E1): the two authorization fixture profiles.
//   A  explicit-grant fixture: catalog defaults + FIXTURE_EXPLICIT_GRANTS
//      (the full regression suite runs on it);
//   B  genuine default-role fixture: the fresh-installation defaults of the
//      final catalog and NOTHING else on the built-in roles. The persisted
//      built-in grant set is compared, by name, with the approved matrix and
//      the build fails on any difference (no undocumented test-only grant).
export const RBAC_PROFILES = ['A', 'B'];
const BUILT_IN_ROLES = ['System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Agency Manager', 'Agency User', 'Finance', 'Read Only'];
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** "Role|permission" lines (sorted) of the approved defaults, plus the profile's explicit grants. */
export function expectedBuiltInGrants(catalog, explicit = {}) {
  const lines = new Set();
  for (const r of catalog.roles) for (const p of r.permissions) lines.add(`${r.name}|${p}`);
  for (const [r, ps] of Object.entries(explicit)) for (const p of ps) lines.add(`${r}|${p}`);
  return [...lines].sort();
}
export const grantLinesSha256 = (lines) => sha256(lines.join('\n'));

export async function seedSecurityFixture(url, creds, { profile = 'A' } = {}) {
  assertSafeDatabaseUrl(url, { expect: 'main' });
  if (!RBAC_PROFILES.includes(profile)) throw new Error(`unknown RBAC fixture profile "${profile}" (A or B)`);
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
    // Phase 1.3 (REV-038): a third tenant for the authorized-aggregation tests.
    const tenants = { A: 'sec-tenant-a', B: 'sec-tenant-b', C: 'sec-tenant-c' };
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
    await agency('AG_C1', 'C', 'Secfix Agency C1 (tenant C home)', true);
    // Phase 1.2 (BD-05): an agency outside every tenant, home of a principal
    // without a selected tenant (mutation-tenant tests).
    await agency('AG_NONE', 'NONE', 'Secfix Agency without tenant', false);

    // ── Phase 1.1-C capability roles (REV-027): purpose-limited custom roles.
    //    SECFIX Attendance Clerk — attendance:read only (no documents:read).
    //    SECFIX Employee Reader  — employees:read only (no documents:read).
    for (const [name, perms] of [['SECFIX Attendance Clerk', ['attendance:read']], ['SECFIX Employee Reader', ['employees:read']]]) {
      const role = await prisma.role.create({ data: { name } });
      roles[name] = role.id;
      for (const pn of perms) {
        const perm = await prisma.permission.findUnique({ where: { name: pn } });
        if (!perm) throw new Error(`canonical seed permission "${pn}" missing`);
        await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: perm.id } });
      }
    }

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
      // Phase 7A (BD-07): a partner-agency user whose role IS listed on the
      // employee routes. Agency Manager is not listed there, so under "role
      // AND permission" it is refused outright; the partner-agency SCOPE rules
      // (own agency + explicit grants, regardless of role name) are exercised
      // through this principal instead.
      ['U_A_AGENCY_RO', 'Read Only',          'AG_A2', ['A:ACTIVE']],
      // Phase 1.2 (BD-05): a role held in tenant B must be assigned FOR tenant B
      // (MembershipRole); the home role never travels into another tenant.
      ['U_MULTI',       'HR Manager',         'AG_A1', ['A:ACTIVE', 'B:ACTIVE:HR Manager']],
      ['U_REVOKE',      'HR Manager',         'AG_A1', ['A:ACTIVE', 'B:ACTIVE']], // B membership is revoked during a test
      ['U_2FA',         'HR Manager',         'AG_A1', ['A:ACTIVE', 'B:ACTIVE'], { twoFactorEnabled: true }],
      ['U_B_HR',        'HR Manager',         'AG_B1', ['B:ACTIVE']],
      ['U_B_RECRUITER', 'Recruiter',          'AG_B1', ['B:ACTIVE']],
      ['U_B_SYSADMIN',  'System Admin',       'AG_B1', ['B:ACTIVE']],
      ['U_A_NOMEMBER',  'HR Manager',         'AG_A1', ['B:REMOVED']],  // home agency in A, only a REMOVED membership in B
      ['U_A_ATTCLERK',  'SECFIX Attendance Clerk', 'AG_A1', ['A:ACTIVE']], // Phase 1.1-C: attendance-only principal
      ['U_A_EMPREADER', 'SECFIX Employee Reader',  'AG_A1', ['A:ACTIVE']], // Phase 1.1-C: employees:read only
      // Phase 1.2 (BD-01/BD-05) principals:
      ['U_MEMBER_NOROLE', 'HR Manager',      'AG_A1', ['A:ACTIVE', 'B:ACTIVE']],           // member of B without a tenant-B role
      ['U_DIFFROLE',    'HR Manager',         'AG_A1', ['A:ACTIVE', 'B:ACTIVE:Read Only']], // HR Manager in A, Read Only in B
      ['U_PA_SUPPORT',  'System Admin',       'AG_A1', ['A:ACTIVE'], {}, 'SUPPORT'],          // PlatformAdmin SUPPORT (read-only across tenants)
      ['U_PA_OPERATOR', 'System Admin',       'AG_A1', ['A:ACTIVE'], {}, 'OPERATOR'],         // PlatformAdmin OPERATOR
      ['U_PA_NOTENANT', 'System Admin',       'AG_NONE', [], {}, 'OPERATOR'],               // PlatformAdmin without a selected tenant
      ['U_PA_SUPPORT_NT', 'System Admin',     'AG_NONE', [], {}, 'SUPPORT'],                // Phase 1.3 (REV-039): SUPPORT without a selected tenant
      ['U_NOTENANT_ADMIN', 'System Admin',    'AG_NONE', []],                               // Phase 2 (REV-047): legacy non-platform user without any tenant (role name only)
      ['U_SUSPENDED_B', 'HR Manager',         'AG_A1', ['A:ACTIVE', 'B:SUSPENDED:HR Manager']], // tenant-B membership SUSPENDED (role kept)
      // Phase 1.3 (REV-038) — three tenants, a different role in each, and a
      // revoked membership. Home agency AG_A1 in tenant A.
      ['U_TRI',         'HR Manager',         'AG_A1', ['A:ACTIVE', 'B:ACTIVE:Read Only', 'C:ACTIVE:SECFIX Attendance Clerk']],
      ['U_TRI_REV',     'HR Manager',         'AG_A1', ['A:ACTIVE', 'B:REMOVED:HR Manager', 'C:ACTIVE:HR Manager']],
    ];
    ids.EMAIL = {};
    for (const [label, role, ag, memberships, extra = {}, paLevel = null] of users) {
      const email = `${label.toLowerCase().replace(/_/g, '.')}@secfix.test`;
      ids.EMAIL[label] = email;
      await prisma.user.create({ data: {
        id: id(label), email, passwordHash: pwHash, firstName: 'Fixture', lastName: label,
        roleId: roles[role], agencyId: ids[ag], status: 'ACTIVE', ...extra,
      } });
      bump('users');
      for (const m of memberships) {
        const [t, status, tenantRole] = m.split(':');
        await prisma.tenantMembership.create({ data: {
          id: id(`TM_${label}_${t}`), userId: ids[label], tenantId: ids[`T_${t}`], status, joinedAt: new Date(NOW - 30 * DAY),
        } });
        bump('tenantMemberships');
        if (tenantRole) {
          await prisma.membershipRole.create({ data: { membershipId: ids[`TM_${label}_${t}`], roleId: roles[tenantRole] } });
          bump('membershipRoles');
        }
      }
      if (paLevel) {
        await prisma.platformAdmin.create({ data: { userId: ids[label], level: paLevel, grantedBy: 'secfix' } });
        bump('platformAdmins');
      }
    }
    ids.EMAIL.U_PLATFORM = creds.SECFIX_ADMIN_EMAIL;

    // ── Phase 7A (BD-07) / 7A-RBAC (D-02 final matrix): explicit grants ────
    // Profile A. Under "role AND permission" a built-in role listed on a route
    // still needs the permission. Since Phase 7A-RBAC Package D the catalog's
    // default role grants ARE the approved final matrix (D-02, R-01..R-11):
    // the grants this fixture formerly added by hand (HR workflow:create /
    // workflow:delete / attendance:create / compliance:update / reports:create,
    // Recruiter workflow:create) are defaults now, and recycle-bin:create no
    // longer opens restore (R-05: recycle-bin:restore). What remains below is
    // the explicit, non-default part the tests need:
    //   - attendance:lock (R-02, explicit-only: no role holds it by default)
    //     for the three lock roles, so the payroll-lock tests can lock;
    //   - Finance attendance:create / attendance:delete — custom grants that
    //     P7AR-R02-CREATE-NOT-LOCK-01 uses to show neither implies lock/unlock
    //     (Finance is not an attendance WRITE role, so they open no write).
    // Profile B (Package E, E1) seeds the defaults only: no explicit grant.
    const FIXTURE_EXPLICIT_GRANTS = profile === 'B' ? {} : {
      'HR Manager': ['attendance:lock'],
      'Finance': ['attendance:create', 'attendance:delete', 'attendance:lock'],
      'System Admin': ['attendance:lock'],
    };
    for (const [roleName, perms] of Object.entries(FIXTURE_EXPLICIT_GRANTS)) {
      for (const pn of perms) {
        const perm = await prisma.permission.findUnique({ where: { name: pn } });
        if (!perm) throw new Error(`canonical seed permission "${pn}" missing`);
        await prisma.rolePermission.upsert({
          where: { roleId_permissionId: { roleId: roles[roleName], permissionId: perm.id } },
          create: { roleId: roles[roleName], permissionId: perm.id }, update: {},
        });
      }
    }
    ids.FIXTURE_EXPLICIT_GRANTS = FIXTURE_EXPLICIT_GRANTS;

    // E1: verify the persisted built-in grant set against the approved matrix
    // (by role and permission name, independent of generated ids).
    const catalogText = readFileSync(join(BACKEND_DIR, 'prisma/permissions/permission-catalog.json'), 'utf8');
    const catalog = JSON.parse(catalogText);
    const expected = expectedBuiltInGrants(catalog, FIXTURE_EXPLICIT_GRANTS);
    const actual = (await prisma.$queryRawUnsafe(
      `SELECT r.name || '|' || p.name AS k FROM role_permissions rp JOIN roles r ON r.id = rp."roleId" JOIN permissions p ON p.id = rp."permissionId"
        WHERE r."deletedAt" IS NULL ORDER BY 1`)).map((x) => x.k).filter((k) => BUILT_IN_ROLES.includes(k.split('|')[0])).sort();
    const missing = expected.filter((k) => !actual.includes(k));
    const extra = actual.filter((k) => !expected.includes(k));
    if (missing.length || extra.length) {
      throw new Error(`RBAC fixture profile ${profile}: the persisted built-in grants differ from the approved matrix (missing ${missing.join(', ') || '—'}; extra ${extra.join(', ') || '—'})`);
    }
    const defaults = expectedBuiltInGrants(catalog);
    ids.RBAC_PROFILE = {
      profile,
      catalogSha256: sha256(catalogText),
      catalogMatrix: catalog.matrix ?? null,
      approvedDefaultsSha256: grantLinesSha256(defaults),
      approvedDefaultGrants: defaults.length,
      persistedBuiltInSha256: grantLinesSha256(actual),
      persistedBuiltInGrants: actual.length,
      explicitGrants: FIXTURE_EXPLICIT_GRANTS,
      equalsApprovedDefaults: grantLinesSha256(actual) === grantLinesSha256(defaults),
      documentedTestRoles: ['SECFIX Attendance Clerk', 'SECFIX Employee Reader'],
    };
    if (profile === 'B' && !ids.RBAC_PROFILE.equalsApprovedDefaults) throw new Error('RBAC fixture profile B is not the approved default matrix');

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
    await employee('E_A_V_MASS', 'A', 'AG_A1');                // mass-assignment victim (own tenant)
    // Phase 1.3 (REV-038): employees of tenants B and C shared with agency
    // AG_A1 (canView), and one tenant-C employee that is not shared.
    await employee('E_B_SH', 'B', 'AG_B1');
    await employee('E_C_SH', 'C', 'AG_C1');
    await employee('E_C1', 'C', 'AG_C1');

    await prisma.employeeAgencyAccess.create({ data: { id: id('EAA_A4_A2'), employeeId: ids.E_A4, agencyId: ids.AG_A2, canView: true, canEdit: false, grantedById: ids.U_A_HR } });
    await prisma.employeeAgencyAccess.create({ data: { id: id('EAA_A5_A2'), employeeId: ids.E_A5, agencyId: ids.AG_A2, canView: false, canEdit: false, grantedById: ids.U_A_HR } });
    // Explicit edit grant for the mass-assignment victim: the employee edit
    // path requires an EmployeeAgencyAccess row with canEdit for any actor
    // whose home agency is not a system agency (employees.service findOne),
    // even inside the same tenant. Without it every PATCH is a 403 and a
    // mass-assignment probe could never reach the write path.
    await prisma.employeeAgencyAccess.create({ data: { id: id('EAA_A_V_MASS_A1'), employeeId: ids.E_A_V_MASS, agencyId: ids.AG_A1, canView: true, canEdit: true, grantedById: ids.U_A_HR } });
    await prisma.employeeAgencyAccess.create({ data: { id: id('EAA_B_SH_A1'), employeeId: ids.E_B_SH, agencyId: ids.AG_A1, canView: true, canEdit: false, grantedById: ids.U_B_HR } });
    await prisma.employeeAgencyAccess.create({ data: { id: id('EAA_C_SH_A1'), employeeId: ids.E_C_SH, agencyId: ids.AG_A1, canView: true, canEdit: false, grantedById: ids.U_B_HR } });
    bump('employeeAgencyAccess', 5);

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
    // Phase 1.0-R (REV-012/013): dedicated candidates so new probes never share state.
    for (const n of [5, 6, 7, 8, 9]) await applicant(`AP_A_CAND${n}`, 'A', 'AG_A1', 'CANDIDATE');
    for (const n of [5, 6]) await applicant(`AP_B_CAND${n}`, 'B', 'AG_B1', 'CANDIDATE');
    // Phase 1.2 (B9): dedicated candidates for the deterministic concurrency tests.
    for (const n of [10, 11, 12]) await applicant(`AP_A_CAND${n}`, 'A', 'AG_A1', 'CANDIDATE');
    // Phase 1.3 (REV-042): dedicated candidates for the approval concurrency tests.
    for (const n of [13, 14, 15, 16]) await applicant(`AP_A_CAND${n}`, 'A', 'AG_A1', 'CANDIDATE');
    await applicant('AP_B_CAND7', 'B', 'AG_B1', 'CANDIDATE');
    // Phase 1.3 (SEC-06): workflow notification recipients.
    await applicant('AP_B_CAND8', 'B', 'AG_B1', 'CANDIDATE');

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
    // The "expiring" documents are compared by the API with the real clock
    // (`/documents/expiring`, the compliance scan), so their expiry follows
    // the run date, not the fixed NOW: anchored to NOW they stopped counting
    // as expiring after 2026-12-11.
    const SOON = new Date(Date.now() + 10 * DAY);
    await document('D_A_EXP', { tenant: 'A', owner: 'E_A2', expiryDate: SOON });
    await document('D_B1', { tenant: 'B', owner: 'E_B1' });
    await document('D_C1', { tenant: 'C', owner: 'E_C1' });            // Phase 1.3 (REV-038)
    await document('D_B_CAND', { tenant: 'B', owner: 'AP_B_CAND', ownerType: 'APPLICANT' });
    await document('D_B_EXP', { tenant: 'B', owner: 'E_B2', expiryDate: SOON });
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
    // Phase 1.2 (BD-01): own-tenant delete by the tenant administrator (positive control).
    await document('D_A_SA_DELETE', { tenant: 'A', owner: 'E_A1' });
    await document('D_A_LIVE_HARD', { tenant: 'A', owner: 'E_A1' }); // live (not deleted) — hard-delete must refuse
    // Storage-path probes (stored path values; see SEC-02 (iii))
    await document('D_A_TRAVERSAL', { tenant: 'A', owner: 'E_A1', fileUrl: '/uploads/../secfix-outside-canary.txt' });
    await document('D_A_SSRF', { tenant: 'A', owner: 'E_A1', fileUrl: `http://127.0.0.1:${SSRF_CANARY_PORT}/secfix-ssrf-canary.pdf` });

    // Phase 1.1-B — dedicated rows for the document policy matrix
    // (tests/12-document-policy.test.mjs). Each row is used by one probe only.
    const gone = { deletedAt: new Date(NOW - DAY), deletedBy: ids.U_A_HR };
    await document('D_P_A_RO', { tenant: 'A', owner: 'E_A1' });          // insufficient-permission victim
    await document('D_P_A_META', { tenant: 'A', owner: 'E_A1' });        // allow-list through the real pipe
    await document('D_P_A_DELETED', { tenant: 'A', owner: 'E_A1', ...gone }); // live operations on a soft-deleted row
    await document('D_P_A_ARCHIVED', { tenant: 'A', owner: 'E_A1', archivedAt: new Date(NOW - DAY), archivedBy: ids.U_A_HR });
    await document('D_P_B_ARCHIVED', { tenant: 'B', owner: 'E_B1', archivedAt: new Date(NOW - DAY), archivedBy: ids.U_B_HR });
    await document('D_P_A_LIVE_RESTORE', { tenant: 'A', owner: 'E_A1' }); // recycle-bin restore of a live row
    await document('D_P_B_PLAT', { tenant: 'B', owner: 'E_B1' });        // valid platform mutation
    await document('D_P_B_RB_PLAT', { tenant: 'B', owner: 'E_B1', deletedAt: new Date(NOW - DAY), deletedBy: ids.U_B_HR });
    await document('D_P_MISMATCH_TA_OWNER_B', { tenant: 'A', owner: 'E_B1' }); // column says A, owner is in B
    id('E_GHOST');                                                        // never created: missing owner
    await document('D_P_ORPHAN_A', { tenant: 'A', owner: 'E_GHOST' });
    await document('D_P_A_CAND_V', { tenant: 'A', owner: 'AP_A_CAND5', ownerType: 'APPLICANT' });
    // Symlink inside the storage root that points outside it (synthetic canary).
    rmSync(join(uploads, 'd_p_a_symlink.pdf'), { force: true });
    symlinkSync(join(SERVER_CWD, 'secfix-outside-canary.txt'), join(uploads, 'd_p_a_symlink.pdf'));
    await document('D_P_A_SYMLINK', { tenant: 'A', owner: 'E_A1', fileUrl: '/uploads/secfix/d_p_a_symlink.pdf' });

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

    // ── Approval scenarios (REV-012). Approver rows use role APPROVER.
    // ASG_A_APR: authorised same-tenant approver flow (WF_A_S1 approver U_A_HR).
    await assignment('ASG_A_APR', 'AP_A_CAND6', 'WF_A', 'A', 'U_A_HR');
    // ASG_A_BYP: stage completion without the mandatory approval.
    await assignment('ASG_A_BYP', 'AP_A_CAND7', 'WF_A', 'A', 'U_A_HR');
    // WF_B_XA: tenant-B workflow whose approver list DELIBERATELY includes a
    // tenant-A user (U_A_HR, no membership in tenant B) next to U_B_HR. This is
    // a fixture-level misconfiguration, written directly, to test whether the
    // tenant boundary holds even when the approver configuration is wrong.
    await workflow('WF_B_XA', 'B', 'U_B_HR');
    for (const u of ['U_B_HR', 'U_A_HR']) await prisma.workflowStageUser.create({ data: { stageId: ids.WF_B_XA_S1, userId: ids[u], role: 'APPROVER' } });
    await assignment('ASG_B_XA', 'AP_B_CAND6', 'WF_B_XA', 'B', 'U_B_HR');
    // WF_A_NOAPR: stage flagged requiresApproval but with NO approver configured
    // (decision BD-31: is the flag alone enforced?).
    await workflow('WF_A_NOAPR', 'A', 'U_A_HR');
    await assignment('ASG_A_NOAPR', 'AP_A_CAND8', 'WF_A_NOAPR', 'A', 'U_A_HR');
    // Inconsistent tenant metadata (decision BD-09): assignment tenant disagrees
    // with its workflow's tenant, and an assignment with tenantId NULL.
    await assignment('ASG_MIX_TA_ON_WFB', 'AP_A_CAND9', 'WF_B', 'A', 'U_B_HR');
    await assignment('ASG_NULL_ON_WFA', 'AP_NULL', 'WF_A', 'A', 'U_A_HR');
    await prisma.candidateWorkflowAssignment.update({ where: { id: ids.ASG_NULL_ON_WFA }, data: { tenantId: null } });
    // Phase 1.2 (B7): a PRIVATE note by U_A_HR (visibility is BD-30/BD-32 —
    // observed only) and a SOFT-DELETED note next to the shared ones on ASG_A_P1.
    await prisma.candidateStageNote.create({ data: { id: id('ASG_A_NPRIV'), progressId: ids.ASG_A_P1, content: 'secfix private note', isPrivate: true, authorId: ids.U_A_HR } });
    await prisma.candidateStageNote.create({ data: { id: id('ASG_A_NDEL'), progressId: ids.ASG_A_P1, content: 'secfix deleted note', authorId: ids.U_A_HR, deletedAt: new Date(NOW - DAY) } });
    bump('stageNotes', 2);
    // Phase 1.2 (B9): concurrent advance on a free (no-approval) workflow.
    await assignment('ASG_A_RACE', 'AP_A_CAND11', 'WF_A_FREE', 'A', 'U_A_HR');
    // Phase 1.2 (B2): one candidate of EACH tenant on the shared global template.
    await assignment('ASG_A_GLOB', 'AP_A_CAND12', 'WF_GLOBAL', 'A', 'U_A_HR');
    // Phase 1.3 (REV-042): approval concurrency. WF_A_CC: stage 1 requires one
    // approval from U_A_HR (APPROVER). WF_A_CFG is a separate copy whose
    // configuration the config-change test modifies (no other test uses it).
    for (const wf of ['WF_A_CC', 'WF_A_CFG']) {
      await workflow(wf, 'A', 'U_A_HR');
      await prisma.workflowStageUser.create({ data: { stageId: ids[`${wf}_S1`], userId: ids.U_A_HR, role: 'APPROVER' } });
    }
    await assignment('ASG_CC_CLOSE', 'AP_A_CAND13', 'WF_A_CC', 'A', 'U_A_HR');
    await assignment('ASG_CC_DUP', 'AP_A_CAND14', 'WF_A_CC', 'A', 'U_A_HR');
    await assignment('ASG_CC_REVOKE', 'AP_A_CAND15', 'WF_A_CC', 'A', 'U_A_HR');
    await assignment('ASG_CC_CFG', 'AP_A_CAND16', 'WF_A_CFG', 'A', 'U_A_HR');
    // Phase 1.3 (SEC-06): tenant-B workflow whose stage 2 lists a tenant-A
    // user (U_A_HR) as RESPONSIBLE next to U_B_HR — a misconfiguration written
    // directly, so a stage notification can be checked for tenant isolation.
    await workflow('WF_B_NOTIF', 'B', 'U_B_HR');
    await prisma.workflowStage.update({ where: { id: ids.WF_B_NOTIF_S1 }, data: { requiresApproval: false } });
    for (const u of ['U_B_HR', 'U_A_HR']) await prisma.workflowStageUser.create({ data: { stageId: ids.WF_B_NOTIF_S2, userId: ids[u], role: 'RESPONSIBLE' } });
    await assignment('ASG_B_NOTIF', 'AP_B_CAND8', 'WF_B_NOTIF', 'B', 'U_B_HR');
    await assignment('ASG_B_GLOB', 'AP_B_CAND7', 'WF_GLOBAL', 'B', 'U_B_HR');

    // ── Legacy employee workflow (SEC-09 L7): one assignment per employee.
    for (const [label, emp, wf, stage, tenant, by] of [
      ['EWA_A1', 'E_A1', 'WF_A', 'WF_A_S1', 'A', 'U_A_HR'],
      ['EWA_B1', 'E_B1', 'WF_B', 'WF_B_S1', 'B', 'U_B_HR'],
      ['EWA_B2', 'E_B2', 'WF_B', 'WF_B_S1', 'B', 'U_B_HR'],
    ]) {
      await prisma.employeeWorkflowAssignment.create({ data: { id: id(label), employeeId: ids[emp], workflowId: ids[wf], currentStageId: ids[stage], tenantId: ids[`T_${tenant}`], assignedById: ids[by] } });
      bump('employeeWorkflowAssignments');
    }

    // ── Legacy /workflow module (SEC-09 L11): a global stage template with one
    // employee of each tenant currently IN_PROGRESS on it.
    await prisma.stageTemplate.create({ data: { id: id('ST_SECFIX'), name: 'SECFIX legacy stage', order: 900, isActive: true } });
    for (const [label, emp] of [['ES_A1', 'E_A1'], ['ES_B1', 'E_B1']]) {
      await prisma.employeeStage.create({ data: { id: id(label), employeeId: ids[emp], stageId: ids.ST_SECFIX, status: 'IN_PROGRESS', startedAt: new Date(NOW - DAY) } });
      bump('employeeStages');
    }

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
    // Phase 1.2 (B7, REV-035): a legacy note on the NULL-tenant employee.
    await profileNote('PN_NULL', 'E_NULL', null, 'U_A_HR');

    // ── Audit logs
    for (const [label, tenant, user] of [['AL_A1', 'A', 'U_A_HR'], ['AL_B1', 'B', 'U_B_HR'], ['AL_B_V', 'B', 'U_B_HR']]) {
      await prisma.auditLog.create({ data: { id: id(label), userId: ids[user], userEmail: ids.EMAIL[user], action: 'SECFIX_FIXTURE', entity: 'Employee', entityId: ids[tenant === 'A' ? 'E_A1' : 'E_B1'], tenantId: ids[`T_${tenant}`] } });
      bump('auditLogs');
    }

    // ── Compliance alerts
    for (const [label, tenant, emp, doc] of [['CA_A1', 'A', 'E_A1', 'D_A1'], ['CA_B1', 'B', 'E_B1', 'D_B1'], ['CA_B_V', 'B', 'E_B1', 'D_B1'], ['CA_A_V', 'A', 'E_A1', 'D_A1']]) {
      await prisma.complianceAlert.create({ data: { id: id(label), entityType: 'EMPLOYEE', entityId: ids[emp], documentId: ids[doc], alertType: 'DOCUMENT_EXPIRING', message: `secfix alert ${label}`, tenantId: ids[`T_${tenant}`] } });
      bump('complianceAlerts');
    }

    // ── Phase 1.1-C: private storage, capabilities, contract links, bulk limits
    // Every file below is synthetic. Paths follow the server-built key
    // formats (StorageService.buildKey) so the static allow-list and the
    // inventory classify them as they would classify real objects.
    const place = (rel, content) => {
      const abs = join(SERVER_CWD, 'uploads', rel);
      mkdirSync(join(abs, '..'), { recursive: true });
      writeFileSync(abs, content);
      return `/uploads/${rel}`;
    };
    const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
    await employee('E_C_A', 'A', 'AG_A1');   // dedicated owner of the 1.1-C document rows
    await employee('E_C_A2', 'A', 'AG_A1');  // second same-tenant employee (contract-link mismatch)
    const pdf = (label) => `%PDF-1.4\n% secfix synthetic placeholder ${label}\n%%EOF\n`;
    // New confidential key format, historical /uploads/secfix format (D_A1)
    // and a historical bare key: all readable through the authorised route.
    await document('D_C_NEWKEY', { tenant: 'A', owner: 'E_C_A', fileUrl: place('documents/secfix/d_c_newkey.pdf', pdf('D_C_NEWKEY')) });
    place('documents/secfix/d_c_barekey.pdf', pdf('D_C_BAREKEY'));
    await document('D_C_BAREKEY', { tenant: 'A', owner: 'E_C_A', fileUrl: 'documents/secfix/d_c_barekey.pdf' });
    await document('D_C_B_NEWKEY', { tenant: 'B', owner: 'E_B1', fileUrl: place('documents/secfix/d_c_b_newkey.pdf', pdf('D_C_B_NEWKEY')) });
    // Active-content file: must never be served inline or as text/html.
    await document('D_C_HTML', { tenant: 'A', owner: 'E_C_A', mimeType: 'text/html', fileUrl: place('documents/secfix/d_c_html.html', '<html><body>secfix active content D_C_HTML</body></html>') });
    // Attendance documents (owner = attendance record).
    await document('D_C_ATT_A', { tenant: 'A', owner: 'AT_A1', ownerType: 'ATTENDANCE', fileUrl: place('documents/secfix/d_c_att_a.pdf', pdf('D_C_ATT_A')) });
    await document('D_C_ATT_B', { tenant: 'B', owner: 'AT_B1', ownerType: 'ATTENDANCE', fileUrl: place('documents/secfix/d_c_att_b.pdf', pdf('D_C_ATT_B')) });
    // Mutation victims for the capability tests.
    await document('D_C_CAP_V', { tenant: 'A', owner: 'E_C_A', fileUrl: place('documents/secfix/d_c_cap_v.pdf', pdf('D_C_CAP_V')) });
    // Bulk-limit cases (suite server: 20 files, 100 000 B per file, 200 000 B total).
    await document('D_C_BULK_BIG1', { tenant: 'A', owner: 'E_C_A', fileSize: 120000, fileUrl: place('documents/secfix/d_c_bulk_big1.pdf', pdf('D_C_BULK_BIG1')) });
    await document('D_C_BULK_BIG2', { tenant: 'A', owner: 'E_C_A', fileSize: 120000, fileUrl: place('documents/secfix/d_c_bulk_big2.pdf', pdf('D_C_BULK_BIG2')) });
    await document('D_C_BULK_HUGEFILE', { tenant: 'A', owner: 'E_C_A', fileSize: 150000, fileUrl: place('documents/secfix/d_c_bulk_huge.pdf', pdf('D_C_BULK_HUGEFILE')) });
    // Stored size understates the real file: the limit must hold on the bytes read.
    await document('D_C_BULK_LIAR', { tenant: 'A', owner: 'E_C_A', fileSize: 64, fileUrl: place('documents/secfix/d_c_bulk_liar.pdf', Buffer.alloc(110000, 0x41)) });
    // Duplicate reference: two rows share one stored object (inventory MULTI_REFERENCED).
    await document('D_C_DUP', { tenant: 'A', owner: 'E_C_A', fileUrl: '/uploads/documents/secfix/d_c_newkey.pdf' });
    // A row whose file does not exist (inventory MISSING_LOCAL; route 404).
    await document('D_C_MISSING', { tenant: 'A', owner: 'E_C_A', fileUrl: '/uploads/documents/secfix/d_c_does_not_exist.pdf' });

    // Attendance record whose tenant (A) disagrees with its employee's (B):
    // its document must not be authorised for either tenant (REV-029).
    await attendance('AT_C_SPLIT', 'E_B1', 'A', 20);
    await document('D_C_ATT_SPLIT', { tenant: 'A', owner: 'AT_C_SPLIT', ownerType: 'ATTENDANCE', fileUrl: place('documents/secfix/d_c_att_split.pdf', pdf('D_C_ATT_SPLIT')) });
    // REV-032: restore vs permanent delete of one soft-deleted document.
    await document('D_C_RACE_RB', { tenant: 'A', owner: 'E_C_A', deletedAt: new Date(NOW - DAY), deletedBy: ids.U_A_HR, fileUrl: place('documents/secfix/d_c_race_rb.pdf', pdf('D_C_RACE_RB')) });
    // REV-032: file access after the owner moves to another tenant.
    await employee('E_C_MOVE', 'A', 'AG_A1');
    await document('D_C_MOVE', { tenant: 'A', owner: 'E_C_MOVE', fileUrl: place('documents/secfix/d_c_move.pdf', pdf('D_C_MOVE')) });

    // Public assets and personal images (served by the static route).
    const logoUrl = place(`agencies/${ids.AG_A1}/logos/secfix-logo.png`, PNG);
    await prisma.agency.update({ where: { id: ids.AG_A1 }, data: { logoUrl } });
    const photoUrl = place(`applicants/${ids.AP_A_CAND}/photos/secfix-photo.png`, PNG);
    await prisma.applicant.update({ where: { id: ids.AP_A_CAND }, data: { photoUrl } });
    ids.FILE_PUBLIC_LOGO = logoUrl;
    ids.FILE_PERSONAL_PHOTO = photoUrl;

    // Phase 1.2 (BD-46): private personal images of every kind, a historical
    // avatar path, and a photo locator that points at a confidential document
    // (the image route must refuse it whatever the row says).
    const empPhotoA = place(`employees/${ids.E_A4}/photos/secfix-emp-a4.png`, PNG);
    await prisma.employee.update({ where: { id: ids.E_A4 }, data: { photoUrl: empPhotoA } });
    const empPhotoB = place(`employees/${ids.E_B1}/photos/secfix-emp-b1.png`, PNG);
    await prisma.employee.update({ where: { id: ids.E_B1 }, data: { photoUrl: empPhotoB } });
    const avatarA = place(`users/${ids.U_A_HR}/avatars/secfix-avatar.png`, PNG);
    await prisma.user.update({ where: { id: ids.U_A_HR }, data: { photoUrl: avatarA } });
    const avatarB = place(`users/${ids.U_B_HR}/avatars/secfix-avatar.png`, PNG);
    await prisma.user.update({ where: { id: ids.U_B_HR }, data: { photoUrl: avatarB } });
    const legacyAvatar = place('avatars/secfix-legacy-avatar.png', PNG);
    await prisma.user.update({ where: { id: ids.U_A_RECRUITER }, data: { photoUrl: legacyAvatar } });
    const notAnImage = place('documents/secfix/e_a2_photo_points_at_document.pdf', pdf('E_A2_FAKE_PHOTO'));
    await prisma.employee.update({ where: { id: ids.E_A2 }, data: { photoUrl: notAnImage } });
    const draftPhoto = place(`application-drafts/${id('DRAFT_A_HR')}/photo/secfix-draft.png`, PNG);
    const draftDoc = place(`application-drafts/${ids.DRAFT_A_HR}/docs/secfix-draft-doc.pdf`, pdf('DRAFT_DOC_A'));
    await prisma.applicationDraft.create({ data: { id: ids.DRAFT_A_HR, createdById: ids.U_A_HR, photoUrl: draftPhoto,
      documents: [{ id: 'secfix-draft-doc-1', name: 'secfix draft doc.pdf', typeName: 'Other', url: draftDoc, mimeType: 'application/pdf', fileSize: 64, uploadedAt: new Date(NOW).toISOString() }] } });
    Object.assign(ids, { FILE_EMP_PHOTO_A4: empPhotoA, FILE_EMP_PHOTO_B1: empPhotoB, FILE_AVATAR_A_HR: avatarA, FILE_AVATAR_LEGACY: legacyAvatar, FILE_DRAFT_PHOTO: draftPhoto, FILE_DRAFT_DOC: draftDoc });

    // Phase 1.2 (BD-10): an employee SHARED with the partner agency (E_A4 →
    // AG_A2, canView) has a document, an attendance record with an attachment
    // and a contract linked to that document. Sharing the employee must not
    // share any of them.
    await document('D_A4_SHARED', { tenant: 'A', owner: 'E_A4', fileUrl: place('documents/secfix/d_a4_shared.pdf', pdf('D_A4_SHARED')) });
    await attendance('AT_A4', 'E_A4', 'A', 21);
    await document('D_A4_ATT', { tenant: 'A', owner: 'AT_A4', ownerType: 'ATTENDANCE', fileUrl: place('documents/secfix/d_a4_att.pdf', pdf('D_A4_ATT')) });
    await prisma.employmentContract.create({ data: { id: id('C_A4_SHARED'), employeeId: ids.E_A4, startDate: new Date(Date.UTC(2026, 0, 5)), documentId: ids.D_A4_SHARED, tenantId: ids.T_A, createdById: ids.U_A_HR } });
    bump('phase12Fixtures', 12);

    // Attachment owners and attachments in both tenants.
    for (const t of ['A', 'B']) {
      const emp = t === 'A' ? 'E_C_A' : 'E_B1';
      const by = ids[`U_${t}_HR`];
      const tenantId = ids[`T_${t}`];
      await prisma.financialRecord.create({ data: { id: id(`FR_C_${t}`), entityType: 'EMPLOYEE', entityId: ids[emp], transactionDate: new Date(NOW - DAY), transactionType: 'ADVANCE', tenantId, createdById: by } });
      await prisma.financialRecordAttachment.create({ data: { id: id(`FRA_C_${t}`), financialRecordId: ids[`FR_C_${t}`], name: `secfix finance ${t}.pdf`, mimeType: 'application/pdf', tenantId, uploadedById: by, fileUrl: place(`finance/secfix/fra_c_${t.toLowerCase()}.pdf`, pdf(`FRA_C_${t}`)) } });
      await prisma.vehicle.create({ data: { id: id(`VH_C_${t}`), registrationNumber: `SECFIX-C-${t}`, make: 'Fixture', model: 'Synthetic', tenantId, createdById: by } });
      await prisma.vehicleDocument.create({ data: { id: id(`VD_C_${t}`), vehicleId: ids[`VH_C_${t}`], name: `secfix vehicle ${t}`, documentType: 'REGISTRATION', fileName: `vehicle-${t}.pdf`, tenantId, uploadedById: by, fileUrl: place(`vehicles/secfix/vd_c_${t.toLowerCase()}.pdf`, pdf(`VD_C_${t}`)) } });
      await prisma.employeeWorkHistory.create({ data: { id: id(`WH_C_${t}`), employeeId: ids[emp], date: new Date(NOW - DAY), eventType: 'NOTE', tenantId, createdById: by } });
      await prisma.employeeWorkHistoryAttachment.create({ data: { id: id(`WHA_C_${t}`), workHistoryId: ids[`WH_C_${t}`], name: `secfix work history ${t}.pdf`, mimeType: 'application/pdf', tenantId, uploadedById: by, fileUrl: place(`employees/${ids[emp]}/work-history/wha_c_${t.toLowerCase()}.pdf`, pdf(`WHA_C_${t}`)) } });
      await prisma.profileNoteAttachment.create({ data: { id: id(`PNA_C_${t}`), noteId: ids[`PN_${t}1`], fileName: `secfix note ${t}.pdf`, fileSize: 64, mimeType: 'application/pdf', fileUrl: place(`profile-notes/secfix/pna_c_${t.toLowerCase()}.pdf`, pdf(`PNA_C_${t}`)) } });
      bump('phase11cAttachments', 4);
    }

    // Employment contracts with existing (historical) link states (REV-030).
    const contract = async (label, emp, doc, startDay) => {
      await prisma.employmentContract.create({ data: { id: id(label), employeeId: ids[emp], startDate: new Date(Date.UTC(2026, 0, startDay)), documentId: doc ? ids[doc] : null, tenantId: ids.T_A, createdById: ids.U_A_HR } });
      bump('contracts');
    };
    await contract('C_C_OK', 'E_C_A', 'D_C_NEWKEY', 1);                 // valid link
    await contract('C_C_OTHER_EMP', 'E_C_A2', 'D_C_NEWKEY', 2);         // same tenant, document of another employee
    await contract('C_C_FOREIGN', 'E_C_A', 'D_C_B_NEWKEY', 3);          // document of another tenant
    await contract('C_C_DELETED', 'E_A1', 'D_A_DELETED', 4);            // soft-deleted document

    ids.__counts = counts;
    writeFileSync(IDS_FILE, JSON.stringify(ids, null, 2));
    return ids;
  } finally {
    await prisma.$disconnect();
    await pool.end().catch(() => {});
  }
}
