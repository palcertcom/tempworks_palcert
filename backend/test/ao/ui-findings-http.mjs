// UI findings F-3 .. F-6 (delivery/UI report), checked through the running
// AO-1 application and, for the screen rules, the screen modules themselves
// (transpiled here, not copied).
// - F-3: a blank optional website is stored as no website; a bad one is refused.
// - F-4: an agency change goes through PATCH /applicants/:id/agency first; the
//   ordinary update keeps refusing it. The screen saves the other fields
//   first, then changes the agency, so a refused save changes nothing.
// - F-5: the finance buttons follow the finance role list and permissions,
//   which are the server's.
// - F-6: the agency roles read the employees of their own agency and those
//   shared with them (decision of 1 January 2027), and nothing more.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const root = (p) => fileURLToPath(new URL('../../../' + p, import.meta.url));

async function screenModule(path) {
  const ts = require('typescript');
  const js = ts.transpileModule(readFileSync(root(path), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
}

export async function uiFindingsCheck(c, http, { live, tokens, ids }) {
  const cases = [];
  const run = async (name, work) => {
    try {
      await work();
      cases.push({ name, ok: true });
    } catch (e) {
      cases.push({ name, ok: false, error: String(e?.message ?? e).split('\n')[0].slice(0, 300) });
    }
  };
  const agencies = [];
  const applicant = randomUUID();
  // The candidate starts in the administrator's own agency, which the
  // administrator can see but, without platform access, not change.
  const from = 'agA';
  const to = randomUUID();
  const agency = (name, website) => ({
    name,
    country: 'XX',
    contactFirstName: 'Test',
    contactLastName: 'Agency',
    email: name.toLowerCase() + '@example.invalid',
    phone: '000',
    ...(website === undefined ? {} : { website }),
  });
  const websiteOf = async (id) => (await c.query(`SELECT website FROM agencies WHERE id=$1`, [id])).rows[0]?.website;
  try {
    await run('U1 F-3 a blank website creates the agency without one', async () => {
      const a = await http('admin', 'POST', '/agencies', 201, agency('Ufx-Blank', ''));
      agencies.push(a.id);
      assert.equal(await websiteOf(a.id), null);
    });
    await run('U2 F-3 a website that is not a URL is still refused', async () => {
      await http('admin', 'POST', '/agencies', 400, agency('Ufx-Bad', 'not a website'));
      const n = (await c.query(`SELECT count(*)::int AS n FROM agencies WHERE name='Ufx-Bad'`)).rows[0].n;
      assert.equal(n, 0);
    });
    await run('U3 F-3 a real website is kept, and a blank one clears it', async () => {
      const a = await http('admin', 'POST', '/agencies', 201, agency('Ufx-Site', 'example.invalid'));
      agencies.push(a.id);
      assert.equal(await websiteOf(a.id), 'example.invalid');
      await http('admin', 'PATCH', '/agencies/' + a.id, 200, { website: '' });
      assert.equal(await websiteOf(a.id), null);
    });

    for (const id of [to])
      await c.query(
        `INSERT INTO agencies(id,name,country,"contactPerson",email,phone,"updatedAt","tenantId") VALUES ($1,$2,'XX','test',$3,'000',now(),'A')`,
        [id, 'Ufx-' + id.slice(0, 8), 'ufx-' + id.slice(0, 8) + '@example.invalid'],
      );
    await c.query(
      `INSERT INTO applicants(id,tier,"firstName","lastName",email,phone,"updatedAt","agencyId","tenantId") VALUES($1,'CANDIDATE','Ufx','Agency','ufx-app@example.invalid','000',now(),$2,'A')`,
      [applicant, from],
    );
    const agencyNow = async () => (await c.query(`SELECT "agencyId" FROM applicants WHERE id=$1`, [applicant])).rows[0].agencyId;
    await run('U4 F-4 without platform access the agency still cannot be changed', async () => {
      await http('admin', 'PATCH', `/applicants/${applicant}/agency`, 403, { agencyId: to });
      assert.equal(await agencyNow(), from);
    });
    await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('ufx-admin','admin','SUPER')`);
    try {
      await run('U5 F-4 the ordinary update refuses an agency change', async () => {
        await http('admin', 'PATCH', '/applicants/' + applicant, 400, { agencyId: to, firstName: 'Ufx' });
        assert.equal(await agencyNow(), from);
      });
      await run('U6 F-4 the screen order works: the update, then the reassignment', async () => {
        const { saveApplicantWithAgency } = await screenModule('src/app/pages/applicants/save-applicant.ts');
        const calls = [];
        const api = {
          reassignAgency: async (id, d) => {
            calls.push('agency');
            return http('admin', 'PATCH', `/applicants/${id}/agency`, 200, d);
          },
          update: async (id, d) => {
            calls.push('update');
            return http('admin', 'PATCH', '/applicants/' + id, 200, d);
          },
        };
        await saveApplicantWithAgency(api, applicant, { agencyId: to, firstName: 'Moved' }, from);
        assert.deepEqual(calls, ['update', 'agency']);
        assert.equal(await agencyNow(), to);
        const h = (
          await c.query(`SELECT "agencyId","removedAt" FROM applicant_agency_history WHERE "applicantId"=$1 ORDER BY "assignedAt"`, [applicant])
        ).rows;
        assert.equal(h.at(-1).agencyId, to);
        assert.equal(h.at(-1).removedAt, null);
        assert.equal((await c.query(`SELECT "firstName" FROM applicants WHERE id=$1`, [applicant])).rows[0].firstName, 'Moved');
      });
      await run('U7b F-4 a refused save leaves the agency unchanged', async () => {
        const { saveApplicantWithAgency } = await screenModule('src/app/pages/applicants/save-applicant.ts');
        const calls = [];
        const api = {
          reassignAgency: async (id, d) => {
            calls.push('agency');
            return http('admin', 'PATCH', `/applicants/${id}/agency`, 200, d);
          },
          update: async (id, d) => {
            calls.push('update');
            await http('admin', 'PATCH', '/applicants/' + id, 400, d);
            throw new Error('refused'); // as apiFetch does on a 400
          },
        };
        await assert.rejects(saveApplicantWithAgency(api, applicant, { agencyId: from, email: 'not-an-email' }, to), /refused/);
        assert.deepEqual(calls, ['update']);
        assert.equal(await agencyNow(), to);
      });
      await run('U7 F-4 an unchanged agency saves without a reassignment', async () => {
        const { saveApplicantWithAgency } = await screenModule('src/app/pages/applicants/save-applicant.ts');
        const calls = [];
        await saveApplicantWithAgency(
          { reassignAgency: async () => calls.push('agency'), update: async () => calls.push('update') },
          applicant,
          { agencyId: to },
          to,
        );
        assert.deepEqual(calls, ['update']);
      });
    } finally {
      await c.query(`DELETE FROM platform_admins WHERE id='ufx-admin'`);
    }

    await run('U8 F-5 the screen finance role lists are the server lists', async () => {
      const screen = await screenModule('src/app/components/finance/finance-access.ts');
      const server = require('../../dist/src/finance/constants');
      assert.deepEqual(screen.FINANCE_WRITE_ROLES, server.FINANCE_WRITE_ROLES);
      assert.deepEqual(screen.FINANCE_STATUS_ROLES, server.FINANCE_STATUS_ROLES);
    });
    await run('U9 F-5 each finance button needs its own finance permission', async () => {
      const { financeAccess } = await screenModule('src/app/components/finance/finance-access.ts');
      const can = (list) => (m, a) => list.includes(m + ':' + a);
      const all = ['finance:create', 'finance:update', 'finance:delete', 'finance:status'];
      assert.deepEqual(financeAccess('Finance', can(all)), { create: true, update: true, remove: true, status: true });
      // HR Manager with employees:update but no finance permission: no finance button.
      assert.deepEqual(financeAccess('HR Manager', can(['employees:update'])), { create: false, update: false, remove: false, status: false });
      // HR Manager is not on the status list, whatever it holds.
      assert.equal(financeAccess('HR Manager', can(all)).status, false);
      assert.equal(financeAccess('HR Manager', can(all)).create, true);
      // A role outside the lists never gets a button.
      assert.deepEqual(financeAccess('Agency Manager', can(all)), { create: false, update: false, remove: false, status: false });
      assert.deepEqual(financeAccess(undefined, can(all)), { create: false, update: false, remove: false, status: false });
    });
    // The fixture gives HR Manager every finance permission; take finance:create
    // away for one request, as in the role catalogue the lab used.
    const grant = `SELECT id FROM permissions WHERE name='finance:create'`;
    await c.query(`DELETE FROM role_permissions WHERE "roleId"='HR Manager' AND "permissionId" IN (${grant})`);
    try {
      await run('U10 F-5 without finance:create the server refuses the record the button no longer offers', async () => {
        await http('alice', 'POST', '/finance', 403, { entityType: 'EMPLOYEE', entityId: randomUUID(), type: 'ADVANCE', amount: 1 });
      });
    } finally {
      await c.query(`INSERT INTO role_permissions("roleId","permissionId") SELECT 'HR Manager',id FROM permissions WHERE name='finance:create' ON CONFLICT DO NOTHING`);
    }

    // F-6 (decision of 1 January 2027): the agency roles read the employees
    // of their own agency and those shared with it (canView), read only.
    const emp = (id, agency, tenant = 'A') =>
      c.query(
        `INSERT INTO employees(id,"firstName","lastName",email,phone,nationality,"dateOfBirth","addressLine1",city,country,"postalCode","updatedAt","agencyId","tenantId")
         VALUES ($1,'Agl',$1,$2,'000','XX','1990-01-01','test','test','XX','000',now(),$3,$4)`,
        [id, id + '@example.invalid', agency, tenant],
      );
    await emp('agl-own', 'agA');
    await emp('agl-c', 'agC');
    await emp('agl-shared', 'agC');
    await emp('agl-hidden', 'agC');
    await c.query(
      `INSERT INTO employee_agency_access(id,"employeeId","agencyId","canView","canEdit") VALUES
       ('agl-g1','agl-shared','agA',true,false),('agl-g2','agl-hidden','agA',false,true)`,
    );
    const auth = (who) => ({ Authorization: 'Bearer ' + tokens[who] });
    const page = (x) => (x && !Array.isArray(x.data) && x.data?.data ? x.data : x);
    const listed = async (who, q = '') => {
      const p = page(await http(who, 'GET', '/employees?limit=100' + q, 200));
      return { ids: new Set((p.data ?? []).map((e) => e.id)), total: p.meta?.total };
    };
    const kpiTotal = async (who, q = '') => {
      const k = await http(who, 'GET', '/employees/kpis?limit=100' + q, 200);
      return (k?.data && typeof k.data === 'object' && 'total' in k.data ? k.data : k).total;
    };
    const mine = ['agl-own', 'agl-shared'];
    const notMine = ['agl-c', 'agl-hidden', ids.B];
    const sees = (l, yes, no, who) => {
      for (const id of yes) assert.ok(l.ids.has(id), `${who} does not see ${id}`);
      for (const id of no) assert.ok(!l.ids.has(id), `${who} sees ${id}`);
    };
    try {
      await run('U11 F-6 an agency user lists its own and shared employees, nothing else', async () => {
        const l = await listed('agent');
        sees(l, [ids.A, ...mine], notMine, 'agent');
        assert.equal(l.total, l.ids.size);
        assert.equal(await kpiTotal('agent'), l.total);
        // Filters and the aggregate view only narrow it.
        sees(await listed('agent', '&search=agl-c'), [], notMine, 'agent search');
        sees(await listed('agent', '&agencyId=agC'), ['agl-shared'], notMine, 'agent agency filter');
        sees(await listed('agent', '&tenantScope=all'), mine, notMine, 'agent all tenants');
        // Another tenant cannot be selected at all.
        await http('agent', 'GET', '/employees?limit=100&tenantId=B', 403);
      });
      await run('U11b F-6 another agency sees its own employees only', async () => {
        sees(await listed('remote'), ['agl-c', 'agl-shared', 'agl-hidden'], [ids.A, ids.B, 'agl-own'], 'remote');
        // Unchanged for the other roles: alice (HR Manager of agA, not the
        // root agency) keeps her agency view.
        sees(await listed('alice'), [ids.A, 'agl-own', 'agl-shared'], ['agl-c', 'agl-hidden', ids.B], 'alice');
      });
      await run('U11c F-6 the detail and photo follow the same scope', async () => {
        await http('agent', 'GET', '/employees/agl-own', 200);
        await http('agent', 'GET', '/employees/agl-shared', 200);
        await http('agent', 'GET', '/employees/agl-c', 403);
        await http('agent', 'GET', '/employees/agl-hidden', 403);
        assert.notEqual((await fetch(live.origin + '/api/v1/employees/' + ids.B, { headers: auth('agent') })).status, 200);
        await http('agent', 'GET', '/employees/agl-c/photo', 404);
        await http('remote', 'GET', '/employees/agl-own', 403);
      });
      await run('U11d F-6 exports, side views and writes stay closed to agency roles', async () => {
        await http('agent', 'GET', '/employees/export/xlsx', 403);
        for (const s of ['documents', 'workflow', 'compliance', 'certifications', 'training'])
          await http('agent', 'GET', `/employees/agl-own/${s}`, 403);
        await http('agent', 'PATCH', '/employees/agl-own', 403, { notes: 'agl' });
        await http('agent', 'POST', '/employees', 403, { firstName: 'Agl' });
        await http('agent', 'DELETE', '/employees/agl-own', 403);
        const [row] = (await c.query(`SELECT notes,"deletedAt" FROM employees WHERE id='agl-own'`)).rows;
        assert.equal(row.notes, null);
        assert.equal(row.deletedAt, null);
      });
      await run('U11e F-6 an agency role never gets the tenant-wide view, even with platform access', async () => {
        await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('agl-pa','agent','SUPER')`);
        try {
          sees(await listed('agent'), mine, notMine, 'agent with platform access');
          await http('agent', 'GET', '/employees/agl-c', 403);
        } finally {
          await c.query(`DELETE FROM platform_admins WHERE id='agl-pa'`);
        }
      });
      // users."agencyId" is NOT NULL, so an agency role without an agency
      // cannot exist; the service still refuses one (agencyScopeOr).
    } finally {
      await c.query(`DELETE FROM employee_agency_access WHERE id IN ('agl-g1','agl-g2')`);
      await c.query(`DELETE FROM employees WHERE id IN ('agl-own','agl-c','agl-shared','agl-hidden')`);
    }
    // Agency edits (decision of 2 January 2027): the personal and contact
    // fields and the photo of an employee the agency holds a canEdit grant
    // for; status, contract, category, notes, agency and tenant stay with HR.
    await emp('age-edit', 'agA');
    await emp('age-noedit', 'agA');
    await emp('age-view', 'agC');
    await emp('age-c', 'agC');
    await c.query(
      `INSERT INTO employee_agency_access(id,"employeeId","agencyId","canView","canEdit") VALUES
       ('age-g1','age-edit','agA',true,true),('age-g2','age-view','agA',true,false),('age-g3','age-c','agC',true,true)`,
    );
    const row = async (id) =>
      (await c.query(`SELECT phone,city,status::text,notes,"agencyId","tenantId","jobTypeId","contractEndDate","photoUrl" FROM employees WHERE id=$1`, [id])).rows[0];
    const photo = (who, id) => {
      const body = new FormData();
      body.append('photo', new Blob([Buffer.from('89504e470d0a1a0a00000000000000000000000000000000', 'hex')], { type: 'image/png' }), 'a.png');
      return fetch(live.origin + '/api/v1/employees/' + id + '/photo', { method: 'PATCH', headers: auth(who), body });
    };
    const storage = live.app.get(require('../../dist/src/common/storage/storage.service').StorageService);
    const upload = storage.uploadFile;
    let stored = 0;
    storage.uploadFile = async (b, opts) => {
      stored++;
      return { url: opts.keyPrefix + '/agency.png' };
    };
    // The role catalogue gives Agency User employees:update; this fixture
    // seeds its read permissions only, so the real grant is added here.
    const granted = (
      await c.query(
        `INSERT INTO role_permissions("roleId","permissionId") SELECT 'Agency User',id FROM permissions WHERE name='employees:update' ON CONFLICT DO NOTHING RETURNING "permissionId"`,
      )
    ).rowCount;
    try {
      await run('U13 agency edits the contact fields of a granted employee', async () => {
        const saved = await http('agent', 'PATCH', '/employees/age-edit', 200, { phone: '+111', city: 'Agency City' });
        assert.equal(saved.phone ?? saved.data?.phone, '+111');
        const r = await row('age-edit');
        assert.equal(r.phone, '+111');
        assert.equal(r.city, 'Agency City');
        const [log] = (await c.query(`SELECT changes FROM audit_logs WHERE "userId"='agent' AND "entityId"='age-edit' AND action='EMPLOYEE_UPDATED'`)).rows;
        assert.deepEqual([...log.changes.fields].sort(), ['city', 'phone']);
        const flag = async (who, id) => {
          const e = await http(who, 'GET', '/employees/' + id, 200);
          return (e?.data && 'firstName' in e.data ? e.data : e).viewerCanEdit;
        };
        assert.equal(await flag('agent', 'age-edit'), true);
        assert.equal(await flag('agent', 'age-noedit'), false);
        assert.equal(await flag('agent', 'age-view'), false);
        assert.equal(await flag('alice', 'age-edit'), undefined);
      });
      await run('U13b a field kept for HR refuses the whole agency request', async () => {
        const before = await row('age-edit');
        for (const body of [
          { status: 'ACTIVE' },
          { notes: 'agency' },
          { jobTypeId: null },
          { agencyId: 'agC' },
          { contractStartDate: '2030-01-01' },
          { contractEndDate: '2030-01-01' },
          { tenantId: 'B' },
          { phone: '+222', status: 'ACTIVE' },
          { city: 'Moved', agencyId: 'agC' },
        ])
          await http('agent', 'PATCH', '/employees/age-edit', 403, body);
        assert.deepEqual(await row('age-edit'), before);
      });
      await run('U13c no canEdit grant, another agency or another tenant: refused', async () => {
        const before = await Promise.all(['age-noedit', 'age-view', 'age-c', ids.B].map(row));
        await http('agent', 'PATCH', '/employees/age-noedit', 403, { phone: '+333' });
        await http('agent', 'PATCH', '/employees/age-view', 403, { phone: '+333' });
        await http('agent', 'PATCH', '/employees/age-c', 403, { phone: '+333' });
        const cross = await fetch(live.origin + '/api/v1/employees/' + ids.B, {
          method: 'PATCH',
          headers: { ...auth('agent'), 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: '+333' }),
        });
        assert.notEqual(cross.status, 200);
        await http('remote', 'PATCH', '/employees/age-edit', 403, { phone: '+333' });
        assert.deepEqual(await Promise.all(['age-noedit', 'age-view', 'age-c', ids.B].map(row)), before);
        // The other agency edits its own granted employee.
        await http('remote', 'PATCH', '/employees/age-c', 200, { phone: '+444' });
        assert.equal((await row('age-c')).phone, '+444');
      });
      await run('U13d photo with the grant only; status, create, delete stay closed', async () => {
        stored = 0;
        assert.equal((await photo('agent', 'age-noedit')).status, 403);
        assert.equal((await photo('agent', 'age-view')).status, 403);
        assert.equal(stored, 0);
        const ok = await photo('agent', 'age-edit');
        assert.equal(ok.status, 200, await ok.text());
        assert.equal(stored, 1);
        assert.match((await row('age-edit')).photoUrl, /^employees\/age-edit\/photos\//);
        const before = await row('age-edit');
        await http('agent', 'PATCH', '/employees/age-edit/status', 403, { status: 'ACTIVE' });
        await http('agent', 'PATCH', '/employees/age-edit/profile-lock', 403, { locked: true });
        await http('agent', 'POST', '/employees', 403, { firstName: 'Agl' });
        await http('agent', 'DELETE', '/employees/age-edit', 403);
        await http('agent', 'GET', '/employees/age-edit/documents', 403);
        assert.deepEqual(await row('age-edit'), before);
      });
      await run('U13e platform access does not widen agency edits', async () => {
        await c.query(`INSERT INTO platform_admins(id,"userId",level) VALUES ('age-pa','agent','SUPER')`);
        try {
          const before = await Promise.all(['age-noedit', 'age-c', 'age-edit'].map(row));
          await http('agent', 'PATCH', '/employees/age-noedit', 403, { phone: '+555' });
          await http('agent', 'PATCH', '/employees/age-c', 403, { phone: '+555' });
          await http('agent', 'PATCH', '/employees/age-edit', 403, { status: 'ACTIVE' });
          assert.equal((await photo('agent', 'age-c')).status, 403);
          assert.deepEqual(await Promise.all(['age-noedit', 'age-c', 'age-edit'].map(row)), before);
        } finally {
          await c.query(`DELETE FROM platform_admins WHERE id='age-pa'`);
        }
      });
    } finally {
      if (granted)
        await c.query(`DELETE FROM role_permissions WHERE "roleId"='Agency User' AND "permissionId" IN (SELECT id FROM permissions WHERE name='employees:update')`);
      storage.uploadFile = upload;
      await c.query(`DELETE FROM employee_agency_access WHERE id IN ('age-g1','age-g2','age-g3')`);
      await c.query(`DELETE FROM employees WHERE id IN ('age-edit','age-noedit','age-view','age-c')`);
    }
    await run('U12 F-6 the menu and screens match the server role lists', async () => {
      const src = readFileSync(root('src/app/components/layout/Sidebar.tsx'), 'utf8');
      const item = src.split('\n').find((l) => /labelKey: 'employees',/.test(l)) ?? '';
      assert.doesNotMatch(item, /hideForRoles/);
      const screen = await screenModule('src/app/pages/employees/employee-agency-view.ts');
      const server = require('../../dist/src/employees/employees.controller');
      assert.deepEqual(screen.AGENCY_READ_ROLES, server.AGENCY_READ_ROLES);
      const service = readFileSync(root('backend/src/employees/employees.service.ts'), 'utf8');
      const roles = /const EMPLOYEE_AGENCY_ROLES = \[([^\]]*)\]/.exec(service)?.[1];
      assert.deepEqual(eval('[' + roles + ']'), server.AGENCY_READ_ROLES);
      const all = () => true;
      const reader = { agencyReader: true, canEdit: false, canEditProfile: false, canDelete: false, canExport: false };
      for (const role of server.AGENCY_READ_ROLES) {
        assert.deepEqual(screen.employeeView(role, all), reader);
        assert.deepEqual(screen.employeeView(role, all, { viewerCanEdit: false }), reader);
        assert.deepEqual(screen.employeeView(role, all, { viewerCanEdit: 'true' }), reader);
        assert.deepEqual(screen.employeeView(role, all, { viewerCanEdit: true }), { ...reader, canEditProfile: true });
      }
      assert.deepEqual(screen.employeeView('HR Manager', all), { agencyReader: false, canEdit: true, canEditProfile: true, canDelete: true, canExport: true });
      assert.deepEqual(screen.employeeView('HR Manager', (m, a) => a !== 'update', { viewerCanEdit: true }), { agencyReader: false, canEdit: false, canEditProfile: false, canDelete: true, canExport: true });
      // Agency edits: one field list and one role list on both sides.
      const policy = require('../../dist/src/employees/employee-agency-edit');
      assert.deepEqual([...screen.AGENCY_EDITABLE_FIELDS], [...policy.AGENCY_EDITABLE_FIELDS]);
      assert.deepEqual(policy.AGENCY_EDIT_ROLES, server.AGENCY_READ_ROLES);
      for (const f of ['status', 'notes', 'agencyId', 'jobTypeId', 'tenantId', 'contractStartDate', 'contractEndDate'])
        assert.ok(!policy.AGENCY_EDITABLE_FIELDS.includes(f), f);
      assert.deepEqual(screen.agencyPayload({ phone: '1', status: 'ACTIVE', notes: 'x', agencyId: 'a', city: undefined }), { phone: '1', city: undefined });
      assert.equal(screen.agencyLocked(true, 'status'), true);
      assert.equal(screen.agencyLocked(true, 'phone'), false);
      assert.equal(screen.agencyLocked(false, 'status'), false);
      const { R2WriteRoutes } = require('../../dist/src/ao/write-routes');
      const { StaffRoutes } = require('../../dist/src/ao/staff-routes');
      const routeRoles = (cls, m) => Reflect.getMetadata('roles', cls.prototype[m]);
      for (const r of policy.AGENCY_EDIT_ROLES) {
        assert.ok(routeRoles(R2WriteRoutes, 'patchEmployee').includes(r));
        assert.ok(routeRoles(StaffRoutes, 'photo').includes(r));
        assert.ok(!routeRoles(R2WriteRoutes, 'createEmployee').includes(r));
        assert.ok(!(routeRoles(StaffRoutes, 'status') ?? Reflect.getMetadata('roles', StaffRoutes)).includes(r));
      }
    });
  } finally {
    await c.query(`DELETE FROM applicant_agency_history WHERE "applicantId"=$1`, [applicant]);
    await c.query(`DELETE FROM applicants WHERE id=$1`, [applicant]);
    await c.query(`DELETE FROM agencies WHERE id=ANY($1::text[])`, [[...agencies, to]]);
  }
  console.log('UI-FINDINGS ' + JSON.stringify(cases));
  const failed = cases.filter((x) => !x.ok);
  if (failed.length) throw new Error('UI-FINDINGS-FAILED ' + failed.map((f) => f.name + ': ' + f.error).join(' | '));
  return { uiFindings: cases.length };
}
