// Attendance reads in the AO-1 application: the list and the single-employee
// view keep to the caller's session tenant whatever the tenant pilot says,
// and an agency caller sees its own agency's employees plus granted ones
// (as the employee list does).
export async function attendanceScope(c, http) {
  const ids = { A: 'att-a', B: 'att-b' };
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
  const listed = async (who) => {
    const r = await http(who, 'GET', '/attendance/employees?month=1&year=2027&limit=100', 200);
    return (r.data ?? r.items ?? []).map((e) => e.id ?? e.employee?.id);
  };
  // The fixture grants no attendance:read; the routes need it (as in production).
  const added = (
    await c.query(`INSERT INTO permissions(id,name,module,action) VALUES('attendance:read','attendance:read','attendance','read') ON CONFLICT (name) DO NOTHING RETURNING id`)
  ).rowCount;
  const roles = ['HR Manager', 'System Admin'];
  await c.query(
    `INSERT INTO role_permissions("roleId","permissionId") SELECT r,p.id FROM unnest($1::text[]) r, permissions p WHERE p.name='attendance:read' ON CONFLICT DO NOTHING`,
    [roles],
  );
  const own = 'att-own';
  for (const [id, agency, tenant] of [[own, 'agA', 'A'], [ids.A, 'agC', 'A'], [ids.B, 'agB', 'B']])
    await c.query(
      `INSERT INTO employees(id,"firstName","lastName",email,phone,nationality,"dateOfBirth","addressLine1",city,country,"postalCode","updatedAt","agencyId","tenantId")
       VALUES ($1,'Attendance','Scope',$2,'000','XX','1990-01-01','test','test','XX','000',now(),$3,$4)`,
      [id, id + '@example.invalid', agency, tenant],
    );
  // A grant that reaches into tenant B (as legacy rows may hold).
  await c.query(
    `INSERT INTO employee_agency_access(id,"employeeId","agencyId","canView","canEdit") VALUES('att-cross',$1,'agA',true,false)`,
    [ids.B],
  );
  try {
    // alice: HR Manager of agency agA, no platform authority (the agency path).
    await run('T1 a member sees its own agency employee without a grant', async () => {
      check((await listed('alice')).includes(own), 'own-agency employee missing from the list');
      await http('alice', 'GET', `/attendance/employees/${own}?month=1&year=2027`, 200);
    });
    await run('T2 a grant into another tenant shows nothing in the list', async () => {
      for (const who of ['alice', 'admin'])
        check(!(await listed(who)).includes(ids.B), who + ' sees the tenant B employee');
    });
    await run('T3 a grant into another tenant opens no single view', async () => {
      for (const who of ['alice', 'admin'])
        await http(who, 'GET', `/attendance/employees/${ids.B}?month=1&year=2027`, 404);
    });
    await run('T4 tenant B sees its employee and not tenant A', async () => {
      const b = await listed('other');
      check(b.includes(ids.B), 'tenant B misses its own employee');
      check(!b.includes(ids.A) && !b.includes(own), 'tenant B sees tenant A employees');
      await http('other', 'GET', `/attendance/employees/${own}?month=1&year=2027`, 404);
    });
  } finally {
    await c.query(`DELETE FROM employee_agency_access WHERE id='att-cross'`);
    await c.query(
      `DELETE FROM role_permissions WHERE "roleId"=ANY($1::text[]) AND "permissionId" IN (SELECT id FROM permissions WHERE name='attendance:read')`,
      [roles],
    );
    if (added) await c.query(`DELETE FROM permissions WHERE name='attendance:read'`);
  }
  console.log('ATTENDANCE-SCOPE ' + JSON.stringify(cases));
  const failed = cases.filter((x) => !x.ok);
  if (failed.length) throw new Error('ATTENDANCE-SCOPE-FAILED ' + failed.map((f) => f.name + ': ' + f.error).join(' | '));
  return { attendanceScope: cases.length };
}
