// Employee sub-resource reads in the AO-1 application (UI finding F-1): the
// workflow, training, performance, financial-profile and agency-access views
// follow the same rule as GET /employees/:id — the caller's agency (own
// agency or a view grant) and the caller's session tenant. A record the
// caller may not open answers as the detail does (403 / 404) and discloses
// nothing. The agency-access list, like its writes, stays with the
// employee's own agency. The applicant financial profile and agency
// history follow the applicant detail in the same way.
export async function employeeReadScope(c, live, tokens, ids) {
  const cases = [];
  const run = async (name, work) => {
    try {
      await work();
      cases.push({ name, ok: true });
    } catch (e) {
      cases.push({ name, ok: false, error: String(e?.message ?? e).split('\n')[0].slice(0, 300) });
    }
  };
  const check = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };
  const get = async (who, route) => {
    const res = await fetch(live.origin + '/api/v1' + route, { headers: { Authorization: 'Bearer ' + tokens[who] } });
    const text = await res.text();
    return { status: res.status, text };
  };
  const subs = ['workflow', 'training', 'performance', 'financial-profile', 'agency-access'];
  const expect = async (who, id, status, only = subs) => {
    const bad = [];
    for (const s of only) {
      const r = await get(who, `/employees/${id}/${s}`);
      if (r.status !== status) bad.push(`${s}=${r.status}`);
      // Nothing of the record may leak on a refusal.
      if (status !== 200 && /Employee-Scope|Haddad|grantedById/.test(r.text)) bad.push(`${s} leaks`);
    }
    check(!bad.length, `${who} ${id}: want ${status}, got ${bad.join(', ')}`);
  };
  const otherAgency = 'ers-c';
  await c.query(
    `INSERT INTO employees(id,"firstName","lastName",email,phone,nationality,"dateOfBirth","addressLine1",city,country,"postalCode","updatedAt","agencyId","tenantId")
     VALUES ($1,'Employee-Scope','Haddad',$2,'000','XX','1990-01-01','test','test','XX','000',now(),'agC','A')`,
    [otherAgency, otherAgency + '@example.invalid'],
  );
  await c.query(
    `INSERT INTO applicants(id,tier,"firstName","lastName",email,phone,"updatedAt","agencyId","tenantId") VALUES('ers-app','CANDIDATE','Employee-Scope','Haddad','ers-app@example.invalid','000',now(),'agA','A'),
       ('ers-app-c','CANDIDATE','Employee-Scope','Haddad','ers-app-c@example.invalid','000',now(),'agC','A')`,
  );
  await c.query(
    `INSERT INTO applicant_financial_profiles(id,"applicantId","bankName","updatedAt") VALUES('ers-fin','ers-app','Employee-Scope Bank',now()),('ers-fin-c','ers-app-c','Employee-Scope Bank',now())`,
  );
  const grants = [];
  const grant = async (id, employeeId, agencyId) => {
    grants.push(id);
    await c.query(
      `INSERT INTO employee_agency_access(id,"employeeId","agencyId","canView","canEdit","grantedById","notes") VALUES($1,$2,$3,true,false,'alice','Employee-Scope')`,
      [id, employeeId, agencyId],
    );
  };
  try {
    // The reference: the detail of a tenant A employee, for tenant B.
    const detail = (await get('other', `/employees/${ids.A}`)).status;
    await run('R1 another tenant gets the detail answer on every sub-resource', async () => {
      check(detail === 403 || detail === 404, 'the detail itself answers ' + detail);
      await expect('other', ids.A, detail);
    });
    await run('R2 a grant into another tenant opens no sub-resource', async () => {
      await grant('ers-cross', ids.A, 'agB');
      check((await get('other', `/employees/${ids.A}`)).status === 404, 'the detail is not 404 with a cross-tenant grant');
      await expect('other', ids.A, 404);
    });
    await run('R3 the own agency reads every sub-resource', async () => {
      await expect('alice', ids.A, 200);
      await expect('admin', ids.A, 200);
    });
    await run('R4 another agency of the same tenant needs a view grant', async () => {
      await expect('alice', otherAgency, 403);
      await grant('ers-view', otherAgency, 'agA');
      await expect('alice', otherAgency, 200, subs.filter((s) => s !== 'agency-access'));
      // Grants stay with the employee's own agency (as the grant writes).
      await expect('alice', otherAgency, 403, ['agency-access']);
    });
    await run('R5 tenant B reads its own employee', async () => {
      await expect('other', ids.B, 200);
    });
    // The same gap on the applicant record: its financial profile and agency
    // history follow the applicant detail.
    // The detail's own answer is the reference for its two sub-resources.
    const applicant = async (who, id, refused) => {
      const detail = (await get(who, `/applicants/${id}`)).status;
      check(refused ? detail === 403 || detail === 404 : detail === 200, `${who} ${id}: the detail answers ${detail}`);
      const bad = [];
      for (const s of ['/financial', '/agency-history']) {
        const r = await get(who, `/applicants/${id}${s}`);
        if (r.status !== detail) bad.push(`${s}=${r.status}`);
        if (refused && /Employee-Scope/.test(r.text)) bad.push(`${s} leaks`);
      }
      check(!bad.length, `${who} ${id}: want ${detail} as the detail, got ${bad.join(', ')}`);
    };
    await run('R6 applicant financial profile and agency history follow the applicant detail', async () => {
      await applicant('other', 'ers-app', true);
      await applicant('alice', 'ers-app', false);
      await applicant('alice', 'ers-app-c', true);
    });
  } finally {
    await c.query(`DELETE FROM employee_agency_access WHERE id=ANY($1::text[])`, [grants]);
    await c.query(`DELETE FROM employees WHERE id=$1`, [otherAgency]);
    await c.query(`DELETE FROM applicant_financial_profiles WHERE id IN ('ers-fin','ers-fin-c')`);
    await c.query(`DELETE FROM applicants WHERE id IN ('ers-app','ers-app-c')`);
  }
  console.log('EMPLOYEE-READ-SCOPE ' + JSON.stringify(cases));
  const failed = cases.filter((x) => !x.ok);
  if (failed.length) throw new Error('EMPLOYEE-READ-SCOPE-FAILED ' + failed.map((f) => f.name + ': ' + f.error).join(' | '));
  return { employeeReadScope: cases.length };
}
