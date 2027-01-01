// UI findings F-3 .. F-6 (delivery/UI report), checked through the running
// AO-1 application and, for the screen rules, the screen modules themselves
// (transpiled here, not copied).
// - F-3: a blank optional website is stored as no website; a bad one is refused.
// - F-4: an agency change goes through PATCH /applicants/:id/agency first; the
//   ordinary update keeps refusing it. The screen saves the other fields
//   first, then changes the agency, so a refused save changes nothing.
// - F-5: the finance buttons follow the finance role list and permissions,
//   which are the server's.
// - F-6: the employee list refuses agency roles, and the menu hides it for them.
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

export async function uiFindingsCheck(c, http) {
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

    await run('U11 F-6 the employee list refuses agency roles', async () => {
      await http('agent', 'GET', '/employees?limit=1', 403);
      await http('alice', 'GET', '/employees?limit=1', 200);
    });
    await run('U12 F-6 the menu hides the employee list for agency roles', async () => {
      const src = readFileSync(root('src/app/components/layout/Sidebar.tsx'), 'utf8');
      const roles = /const AGENCY_ROLES = \[([^\]]*)\]/.exec(src)?.[1];
      assert.deepEqual(eval('[' + roles + ']'), ['Agency User', 'Agency Manager']);
      const item = src.split('\n').find((l) => /labelKey: 'employees',/.test(l)) ?? '';
      assert.match(item, /hideForRoles: AGENCY_ROLES/);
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
