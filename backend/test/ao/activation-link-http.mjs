// GET /users/:id/activation-link in the AO-1 application. The route stores a
// new activation token; the legacy service reads through the read-only client
// and answered 500. AoActivationLink writes it through the qualified writer.
export async function activationLink(c, http) {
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
  const before = process.env.FRONTEND_URL;
  process.env.FRONTEND_URL = 'https://careers.example.invalid';
  const pending = 'link-pending', active = 'link-active';
  const tokenOf = (r) => /\/activate\?token=([a-f0-9]{64})$/.exec(r?.url ?? '')?.[1];
  const live = async () =>
    (await c.query(`SELECT count(*)::int AS n FROM activation_tokens WHERE "userId"=$1 AND "usedAt" IS NULL`, [pending])).rows[0].n;
  // The fixture grants no users:read; the route needs it (as in production).
  const added = (
    await c.query(`INSERT INTO permissions(id,name,module,action) VALUES('users:read','users:read','users','read') ON CONFLICT (name) DO NOTHING RETURNING id`)
  ).rowCount;
  await c.query(`INSERT INTO role_permissions("roleId","permissionId") SELECT 'System Admin',id FROM permissions WHERE name='users:read' ON CONFLICT DO NOTHING`);
  try {
    for (const [id, status] of [[pending, 'PENDING'], [active, 'ACTIVE']]) {
      await c.query(
        `INSERT INTO users(id,email,"passwordHash","firstName","lastName","roleId","agencyId",status,"updatedAt")
         VALUES($1,$2,'locked','Test','Link','Read Only','agA',$3::"UserStatus",now())`,
        [id, id + '@example.invalid', status],
      );
      await c.query(`INSERT INTO tenant_memberships(id,"userId","tenantId") VALUES($1,$2,'A')`, ['m-' + id, id]);
    }
    let first, second;
    await run('L1 administrator gets a link with a fresh token', async () => {
      first = tokenOf(await http('admin', 'GET', `/users/${pending}/activation-link`, 200));
      check(first, 'no token in the link');
      check((await live()) === 1, 'expected one unused token');
      const [row] = (
        await c.query(`SELECT operation,actor,tenant FROM ao_events WHERE subject=$1 AND operation='ACTIVATION_LINK_ISSUED'`, [pending])
      ).rows;
      check(row && row.actor === 'admin' && row.tenant === 'A', 'issue not recorded');
    });
    await run('L2 a second link retires the first token', async () => {
      second = tokenOf(await http('admin', 'GET', `/users/${pending}/activation-link`, 200));
      check(second && second !== first, 'no new token');
      check((await live()) === 1, 'old token still usable');
      await http(null, 'POST', '/auth/activate', 400, { token: first, password: 'Test9@account' });
    });
    await run('L3 the issued link activates the account', async () => {
      const r = await http(null, 'POST', '/auth/activate', 200, { token: second, password: 'Test9@account' });
      check(r.accessToken, 'no session');
      const s = (await c.query(`SELECT status::text FROM users WHERE id=$1`, [pending])).rows[0].status;
      check(s === 'ACTIVE', 'status ' + s);
    });
    await run('L4 an active account gets no link', async () => {
      await http('admin', 'GET', `/users/${active}/activation-link`, 400);
    });
    await run('L5 another tenant gets no link', async () => {
      const n = (await c.query(`SELECT count(*)::int AS n FROM activation_tokens WHERE "userId"=$1`, [active])).rows[0].n;
      await http('other', 'GET', `/users/${active}/activation-link`, 404).catch(async () =>
        http('other', 'GET', `/users/${active}/activation-link`, 403),
      );
      const m = (await c.query(`SELECT count(*)::int AS n FROM activation_tokens WHERE "userId"=$1`, [active])).rows[0].n;
      check(m === n, 'token written for another tenant');
    });
    await run('L6 a caller without the role gets no link', async () => {
      await http('reader', 'GET', `/users/${active}/activation-link`, 403);
    });
  } finally {
    await c.query(`DELETE FROM role_permissions WHERE "roleId"='System Admin' AND "permissionId" IN (SELECT id FROM permissions WHERE name='users:read')`);
    if (added) await c.query(`DELETE FROM permissions WHERE name='users:read'`);
    if (before === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = before;
  }
  console.log('ACTIVATION-LINK ' + JSON.stringify(cases));
  const failed = cases.filter((x) => !x.ok);
  if (failed.length) throw new Error('ACTIVATION-LINK-FAILED ' + failed.map((f) => f.name + ': ' + f.error).join(' | '));
  return { activationLink: cases.length };
}
