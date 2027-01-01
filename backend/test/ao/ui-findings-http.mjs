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
      for (const role of server.AGENCY_READ_ROLES)
        assert.deepEqual(screen.employeeView(role, all), { agencyReader: true, canEdit: false, canDelete: false, canExport: false });
      assert.deepEqual(screen.employeeView('HR Manager', all), { agencyReader: false, canEdit: true, canDelete: true, canExport: true });
      assert.deepEqual(screen.employeeView('HR Manager', (m, a) => a !== 'update'), { agencyReader: false, canEdit: false, canDelete: true, canExport: true });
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
