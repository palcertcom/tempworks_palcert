// Read-only: classify every (route × role) default-grant gap (role-gaps.json) into the five D-02 classes.
// Classes: 1 GRANT (legitimate, needs an approved grant), 2 SELF (own-account self-service policy),
//          3 DENY (intentional denial, least privilege), 4 DECL (obsolete / incorrect route declaration),
//          5 DECIDE (unresolved business decision).
// A route-level rule wins over a (role, permission) rule. Every gap must receive exactly one class.
import { readFileSync, writeFileSync } from 'node:fs';
const [gapsFile, routesFile, outJson] = process.argv.slice(2);
const d = JSON.parse(readFileSync(gapsFile, 'utf8'));
const rr = JSON.parse(readFileSync(routesFile, 'utf8')); const R = rr.routes || rr;
const idx = Object.fromEntries(R.map((r) => [`${r.method} ${r.path}`, r]));

const SELF = new Set(['GET /users/me', 'PATCH /users/profile', 'PATCH /users/preferences', 'PATCH /users/me/profile', 'POST /users/me/photo']);
// Route-level rules (route → [class, function, reason]).
const ROUTE = {
  'GET /company-profiles': [4, 'Company profiles', 'role name "Officer" does not exist (typo in @Roles); no grant can satisfy it — correct the declaration to an existing role or remove it'],
  'POST /documents/bulk-download': [4, 'Documents: bulk download', 'a read operation (ZIP of documents the caller may read) declared with documents:create; proposed declaration documents:read (+ per-document policy, unchanged)'],
  'POST /reports/:id/export': [4, 'Reports: export', 'export declared with reports:create although reports:export exists and is held by HR, Compliance Officer and Finance; proposed declaration reports:export'],
  'POST /recycle-bin/:entityType/:id/restore': [4, 'Recycle bin: restore', 'restore declared with recycle-bin:create although recycle-bin:restore exists (held by no default role); after correction, who restores is decision R-05'],
  'GET /company-profiles/:id': [4, 'Company profiles', 'the detail view requires settings:read while the list requires attendance:read; align the detail with the list (attendance:read) so the same roles see list and detail'],
};
// (role|permission) rules → [class, function, reason]. Platform-only routes are handled first (class 3).
const PAIR = {
  'HR Manager|agencies:create': [5, 'Agencies: create', 'R-01: may HR create partner agencies, or only the tenant System Admin? Recommendation: System Admin only'],
  'HR Manager|agencies:manage-permissions': [3, 'Agencies: permission overrides', 'agency permission overrides change what an agency can do: tenant administrator function'],
  'HR Manager|applicants:delete': [1, 'Applicants: delete and deletion requests', 'HR decides the agencies\' deletion requests and deletes applicants (DELETE /applicants/:id, delete-requests)'],
  'HR Manager|attendance:create': [1, 'Attendance: record and bulk entry', 'HR records attendance (POST /attendance, /bulk, /bulk-apply); the payroll lock route on the same permission is R-02'],
  'HR Manager|attendance:update': [1, 'Attendance: edit', 'HR corrects attendance records'],
  'HR Manager|attendance:delete': [1, 'Attendance: delete', 'HR deletes attendance records; the payroll lock route on the same permission is R-02'],
  'HR Manager|compliance:update': [1, 'Compliance: alerts', 'HR already holds compliance:resolve; updating an alert is the same work'],
  'HR Manager|finance:read': [5, 'Finance: employee/applicant transactions', 'R-03: does HR see employee finances? Recommendation: read only'],
  'HR Manager|finance:create': [5, 'Finance: create', 'R-03: recommendation: Finance only (least privilege)'],
  'HR Manager|finance:update': [5, 'Finance: update', 'R-03: recommendation: Finance only'],
  'HR Manager|finance:delete': [5, 'Finance: delete', 'R-03: recommendation: Finance only'],
  'HR Manager|finance:export': [5, 'Finance: export', 'R-03: recommendation: Finance only'],
  'HR Manager|job-ads:delete': [1, 'Job ads: delete', 'HR already creates, updates and publishes job ads'],
  'HR Manager|reports:create': [1, 'Reports: create / edit definitions', 'HR builds its own reports (POST/PUT /reports)'],
  'HR Manager|reports:delete': [1, 'Reports: delete definitions', 'same owner as create'],
  'HR Manager|roles:read': [1, 'Roles: list for user administration', 'HR creates and updates users (users:create/update) and must see the role list to assign one; read only'],
  'HR Manager|settings:create': [5, 'Company profiles: manage', 'R-04: who maintains the company (employer) profiles: HR, Finance or the tenant administrator only?'],
  'HR Manager|settings:update': [5, 'Company profiles: manage', 'R-04'],
  'HR Manager|settings:delete': [5, 'Company profiles: manage', 'R-04'],
  'HR Manager|settings:read': [5, 'Settings: contract document-type mapping (read)', 'R-04: read of the platform-wide contract document-type mapping'],
  'HR Manager|vehicles:create': [5, 'Vehicles: fleet management', 'R-06: who manages the fleet (vehicles, maintenance, workshops, drivers)? HR holds vehicles:read only'],
  'HR Manager|vehicles:update': [5, 'Vehicles: fleet management', 'R-06'],
  'HR Manager|vehicles:delete': [5, 'Vehicles: fleet management', 'R-06'],
  'HR Manager|vehicles:export': [5, 'Vehicles: export', 'R-06'],
  'HR Manager|workflow:create': [1, 'Workflows: templates, stages, assignment, approval', 'HR runs the recruitment pipelines (create/copy workflows, stages, access users, assign, advance, approve)'],
  'HR Manager|workflow:delete': [1, 'Workflows: remove stages, access, assignments, notes', 'same pipeline ownership; note deletion stays limited by the note policy'],
  'Recruiter|attendance:create': [5, 'Attendance: record', 'R-07: do recruiters record attendance? Recommendation: no (HR)'],
  'Recruiter|attendance:update': [5, 'Attendance: edit', 'R-07'],
  'Recruiter|attendance:delete': [5, 'Attendance: delete', 'R-07'],
  'Recruiter|employees:update': [3, 'Employees: contracts and work history', 'contracts and work history are HR records; Recruiter holds employees:read only'],
  'Recruiter|finance:read': [3, 'Finance: read', 'financial data, least privilege'],
  'Recruiter|job-ads:delete': [3, 'Job ads: delete', 'deletion stays with HR; Recruiter keeps create / update'],
  'Recruiter|vehicles:read': [3, 'Vehicles: read', 'fleet data is not part of recruitment'],
  'Recruiter|workflow:create': [1, 'Workflows: assign, advance, approve, stage notes', 'core recruitment work on the pipeline board'],
  'Recruiter|workflow:update': [1, 'Workflows: progress, current stage, flag, complete', 'core recruitment work on the pipeline board'],
  'Recruiter|workflow:delete': [1, 'Workflows: remove assignments, delete notes', 'pipeline housekeeping; note deletion stays limited by the note policy'],
  'Compliance Officer|agencies:read': [1, 'Agencies: read', 'compliance checks agency documents and staff; read only'],
  'Compliance Officer|applicants:export': [3, 'Applicants: export', 'bulk personal-data export, least privilege'],
  'Compliance Officer|applicants:update': [3, 'Applicants: stage and owner', 'moving or reassigning applicants is recruitment work'],
  'Compliance Officer|compliance:update': [1, 'Compliance: alerts', 'the Compliance Officer\'s core function; it already holds compliance:resolve'],
  'Compliance Officer|finance:read': [3, 'Finance: employee financial profile', 'financial data, least privilege'],
  'Compliance Officer|vehicles:export': [3, 'Vehicles: export', 'export is a separate capability; read stays'],
  'Compliance Officer|workflow:create': [5, 'Legacy workflow: work permits and visas', 'R-08: does the Compliance Officer open work-permit / visa cases (legacy /workflow routes)? Recommendation: yes'],
  'Finance|applicants:export': [3, 'Applicants: export', 'bulk personal-data export, least privilege'],
  'Finance|attendance:create': [1, 'Payroll locks: lock a period', 'Finance closes payroll periods (route lists Finance; Phase 3 – 4 design)'],
  'Finance|attendance:delete': [1, 'Payroll locks: unlock a period', 'same owner as locking'],
  'Finance|compliance:read': [3, 'Compliance dashboard', 'not part of finance work'],
  'Finance|documents:read': [5, 'Documents: read', 'R-09: does Finance need the document module (it has its own finance attachments)? Recommendation: no'],
  'Finance|job-ads:read': [3, 'Job ads: read', 'not part of finance work'],
  'Finance|reports:create': [1, 'Reports: create / edit definitions', 'Finance builds financial reports'],
  'Finance|reports:delete': [1, 'Reports: delete definitions', 'same owner as create'],
  'Finance|settings:create': [5, 'Company profiles: manage', 'R-04'],
  'Finance|settings:update': [5, 'Company profiles: manage', 'R-04'],
  'Finance|settings:delete': [5, 'Company profiles: manage', 'R-04'],
  'Finance|vehicles:read': [5, 'Vehicles: read', 'R-06: vehicle costs may be a finance concern; recommendation: no until R-06 is decided'],
  'Finance|vehicles:export, vehicles:read': [5, 'Vehicles: export', 'R-06'],
  'Finance|workflow:read': [3, 'Workflows: read', 'recruitment pipelines are not part of finance work'],
  'Agency Manager|applicants:delete': [1, 'Applicants: request deletion', 'only creates a deletion REQUEST that HR decides; the route lists the agency roles explicitly'],
  'Agency User|applicants:delete': [5, 'Applicants: request deletion', 'R-10: may an agency user (not only the manager) request deletion? Recommendation: yes, it is only a request'],
};

const out = [];
for (const g of d.gaps) {
  const r = idx[g.route];
  let c;
  if (SELF.has(g.route)) c = [2, 'Own account (self-service)', 'own-account operation: policy S-1 of 78 §4, not a users:* grant'];
  else if (r?.platformOnly) c = [3, 'Platform-wide settings', `platform-only (${r.platformOnly}) since Phase 5 BD-48 / Phase 7A E3: a tenant role never passes; the tenant roles in @Roles are inert (optional clean-up, no access change)`];
  else if (ROUTE[g.route]) c = ROUTE[g.route];
  else c = PAIR[`${g.role}|${g.missing}`];
  if (!c) throw new Error(`unclassified gap: ${g.role} ${g.route} ${g.missing}`);
  out.push({ role: g.role, route: g.route, missing: g.missing, cls: c[0], fn: c[1], reason: c[2], file: g.file });
}
const byCls = {}; for (const x of out) byCls[x.cls] = (byCls[x.cls] || 0) + 1;
const pairs = new Map(); for (const x of out) { const k = `${x.role}|${x.missing}|${x.cls}`; pairs.set(k, (pairs.get(k) || 0) + 1); }
const pairCls = {}; for (const k of pairs.keys()) { const c = k.split('|')[2]; pairCls[c] = (pairCls[c] || 0) + 1; }
const permsCls = {}; for (const c of [1, 2, 3, 4, 5]) permsCls[c] = new Set(out.filter((x) => x.cls === c).flatMap((x) => x.missing.split(', '))).size;
const fnCls = {}; for (const c of [1, 2, 3, 4, 5]) fnCls[c] = new Set(out.filter((x) => x.cls === c).map((x) => x.fn)).size;
const summary = { gaps: out.length, routePairsByClass: byCls, rolePermissionGroupsByClass: pairCls, uniquePermissionsByClass: permsCls, functionsByClass: fnCls,
  uniqueRoutes: new Set(out.map((x) => x.route)).size, uniquePermissions: new Set(out.flatMap((x) => x.missing.split(', '))).size };
writeFileSync(outJson, JSON.stringify({ summary, gaps: out }, null, 1));
console.log(JSON.stringify(summary, null, 1));
