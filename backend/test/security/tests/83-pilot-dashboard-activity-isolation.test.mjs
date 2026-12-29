// Local pilot (TempWorks Software2), tenant isolation first: LP-LEAK-01.
//
// The dashboard's "Recent activity" widget (GET /reports/dashboard,
// `recentActivity`) lists audit-log entries: action, entity, entity id and
// the acting user's e-mail. Found during the pilot: a Tenant A user saw
// Tenant B entries there. Expected: a non-platform caller sees only audit
// rows stamped with its own session tenant: no row of another tenant and
// no unstamped (NULL tenant) row. After a tenant switch the widget follows
// the new tenant, and nothing of the previous tenant remains. The same
// predicate as the audit-log screen (SEC-30, logs.service auditTenantPredicate).
//
// R2 also checks logs:read, directory redaction on switch, and the
// composition of driver search with platform tenant selection.
import { after, before } from 'node:test';
import { secTest, assert, assertOk, violation, need } from '../lib/harness.mjs';
import { api, ids, login, payloadOf, switchTenant } from '../lib/http.mjs';
import { q, closeDb } from '../lib/db.mjs';

after(closeDb);

const MARK = 'LPLEAK01';
const ROWS = {};
let seeded;
async function seed() {
  if (seeded) return seeded;
  seeded = (async () => {
    // Newest rows of the whole table (one minute ahead), so that a widget
    // without a tenant predicate would show them to every caller.
    const at = new Date(Date.now() + 60_000);
    for (const [label, tenant] of [['A', ids.T_A], ['B', ids.T_B], ['C', ids.T_C], ['NULL', null]]) {
      const id = `${MARK}-${label}-${Math.random().toString(36).slice(2, 10)}`;
      await q(`INSERT INTO audit_logs (id, "userId", "userEmail", action, entity, "entityId", "createdAt", "tenantId")
               VALUES ($1, NULL, $2, $3, 'Employee', $4, $5, $6)`,
      [id, `${label.toLowerCase()}.auditor@secfix.test`, `${MARK}_${label}`, `entity-${label}`, at, tenant]);
      ROWS[label] = id;
    }
    return ROWS;
  })();
  return seeded;
}
before(seed);

async function token(label) {
  const l = await login(label);
  need(l.accessToken, `login ${label} failed (HTTP ${l.status})`);
  return l.accessToken;
}
async function activityIds(tok, what) {
  const r = await api('GET', '/reports/dashboard', { token: tok });
  assertOk(r, `${what}: dashboard`);
  const b = payloadOf(r) ?? r.body;
  need(Array.isArray(b?.recentActivity), `${what}: dashboard has no recentActivity array`);
  return new Set(b.recentActivity.map((x) => x.id));
}
function onlyOwn(seen, own, what) {
  const foreign = Object.entries(ROWS).filter(([k, id]) => k !== own && seen.has(id)).map(([k]) => k);
  violation('NO_FOREIGN_DATA', foreign.length === 0, `${what}: recent activity shows audit rows of ${foreign.join(', ')}`, { foreign });
  assert.ok(seen.has(ROWS[own]), `${what}: own-tenant (${own}) row missing from recent activity`);
}

secTest('LP-LEAK-01-SINGLE', { area: 'reports', sec: ['TW-025', 'SEC-30', 'BD-05'], title: 'dashboard recent activity: single-tenant users see only their own tenant\'s audit rows' }, async () => {
  const restricted = await activityIds(await token('U_A_READONLY'), 'read-only without logs:read');
  violation('NO_FOREIGN_DATA', restricted.size === 0, 'Activity visible without logs:read', {});
  for (const [label, own] of [['U_A_HR', 'A'], ['U_B_HR', 'B']]) {
    onlyOwn(await activityIds(await token(label), label), own, label);
  }
});

secTest('LP-LEAK-01-SWITCH', { area: 'reports', sec: ['TW-025', 'SEC-30', 'BD-05'], title: 'dashboard recent activity follows a tenant switch; nothing of the previous tenant remains' }, async () => {
  const tokA = await token('U_MULTI');
  onlyOwn(await activityIds(tokA, 'U_MULTI in A'), 'A', 'U_MULTI in A');
  const sw = await switchTenant(tokA, ids.T_B);
  need(sw.accessToken, `switch to B failed (HTTP ${sw.status})`);
  onlyOwn(await activityIds(sw.accessToken, 'U_MULTI after switch to B'), 'B', 'U_MULTI after switch to B');
  for (const endpoint of ['/users?limit=200', '/users/'+ids.U_MULTI]) {
    const r = await api('GET', endpoint, {token:sw.accessToken});
    assertOk(r, endpoint);
    const data = payloadOf(r);
    const rows = Array.isArray(data) ? data : (data?.data ?? [data]);
    const member = rows.find(u=>u.id===ids.U_MULTI);
    need(member, 'active member should still appear after switching');
    violation('NO_FOREIGN_DATA', member.agencyId===null && member.agency===null, 'Foreign home agency exposed after switching', {});
  }
});

// ── LP-LEAK-02: attendance employee list ─────────────────────────────────
// GET /attendance/employees listed employees of every tenant to a tenant
// user while the tenant pilot is off (the default): its caller predicate is
// empty in that mode. Expected: the employees list's session-tenant rule.
async function attendanceEmployeeTenants(tok, what, { nonEmpty = false, query = "" } = {}) {
  const r = await api('GET', '/attendance/employees?limit=200' + query, { token: tok });
  assertOk(r, `${what}: attendance employees`);
  const b = payloadOf(r) ?? r.body;
  const rows = Array.isArray(b) ? b : (b?.data ?? b?.items ?? []);
  const idsSeen = rows.map((x) => x.id).filter(Boolean);
  // Only where the fixture grants rows (U_A_HR) is an empty list a setup
  // problem; elsewhere the agency-grant rule may legitimately yield none.
  if (nonEmpty) need(idsSeen.length > 0, `${what}: attendance employee list is empty (fixture precondition)`);
  if (!idsSeen.length) return [];
  const t = await q(`SELECT e.id, COALESCE(e."tenantId", a."tenantId") AS tenant FROM employees e LEFT JOIN agencies a ON a.id = e."agencyId" WHERE e.id = ANY($1::text[])`, [idsSeen]);
  return t.map((x) => x.tenant);
}
secTest('LP-LEAK-02-ATTENDANCE-LIST', { area: 'attendance', sec: ['TW-025', 'SEC-10', 'BD-05'], title: 'attendance employee list: only employees of the session tenant (also after a tenant switch)' }, async () => {
  for (const [label, own, nonEmpty] of [['U_A_HR', ids.T_A, true], ['U_B_HR', ids.T_B, false]]) {
    const tenants = await attendanceEmployeeTenants(await token(label), label, { nonEmpty });
    const foreign = tenants.filter((t) => t !== own);
    violation('NO_FOREIGN_DATA', foreign.length === 0, `${label}: attendance employee list shows ${foreign.length} employee(s) of another tenant or none`, { foreign });
  }
  const platform = await token('U_PLATFORM');
  for (const tenant of [ids.T_A, ids.T_B]) {
    const filtered = await attendanceEmployeeTenants(platform, 'platform filter', {
      nonEmpty: true, query: '&driversOnly=true&search=Secfixson&tenantId=' + tenant,
    });
    violation('NO_FOREIGN_DATA', filtered.every(t => t === tenant), 'Driver search discarded the platform tenant filter', { filtered });
  }
  const tokA = await token('U_MULTI');
  const sw = await switchTenant(tokA, ids.T_B);
  need(sw.accessToken, `switch to B failed (HTTP ${sw.status})`);
  const after = await attendanceEmployeeTenants(sw.accessToken, 'U_MULTI after switch to B');
  violation('NO_FOREIGN_DATA', after.every((t) => t === ids.T_B), 'U_MULTI after switch to B: attendance list still shows another tenant', { after });
});
