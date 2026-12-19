// Phase 7B operator toolkit — target identity and EFFECTIVE privilege
// preflight (README §3). Nothing here trusts information_schema grant views
// filtered by current_user: every check uses has_*_privilege / pg_has_role
// against EVERY role the session can reach (its own role, every role it
// inherits from and every role it could SET ROLE to), so privileges that
// arrive through role membership or through PUBLIC are included.
//
// The assessment refuses (verdict REFUSED) when any reachable role:
//   * is superuser, or has CREATEROLE, CREATEDB, REPLICATION or BYPASSRLS;
//   * is a member of a predefined role other than the read/monitoring ones;
//   * owns the database, a non-system schema, relation or function;
//   * can CREATE in the database or in a non-system schema;
//   * can INSERT / UPDATE / DELETE / TRUNCATE / REFERENCES / TRIGGER (or
//     MAINTAIN, PostgreSQL 17+) on any relation, or a column of one;
//   * can use or update a sequence (nextval / setval);
//   * can execute a SECURITY DEFINER function in a non-system schema;
//   * is one of the declared application roles (an application credential is
//     never a substitute for the read-only role).
import { roTx, sha256 } from './core.mjs';

const ALLOWED_PREDEFINED = new Set(['pg_read_all_data', 'pg_read_all_settings', 'pg_read_all_stats', 'pg_stat_scan_tables', 'pg_monitor']);
const SYSTEM_SCHEMA = `n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp\\_%'`;

export async function identify(c, target) {
  const id = await roTx(c, async () => (await c.query(`
    SELECT current_database() AS database, current_user AS "currentUser", session_user AS "sessionUser",
           (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS "databaseOid",
           current_setting('server_version_num') AS "serverVersionNum", current_setting('server_version') AS "serverVersion",
           inet_server_port() AS "serverPort", pg_is_in_recovery() AS "inRecovery",
           current_setting('transaction_read_only') AS "transactionReadOnly",
           current_setting('default_transaction_read_only') AS "sessionDefaultReadOnly",
           current_setting('is_superuser') AS "isSuperuser"`)).rows[0], { timeoutMs: target.statementTimeoutMs });
  let systemIdentifier = null;
  try { systemIdentifier = await roTx(c, async () => (await c.query(`SELECT system_identifier::text AS s FROM pg_control_system()`)).rows[0].s, { timeoutMs: target.statementTimeoutMs }); } catch { /* not granted: fingerprint without it */ }
  const fingerprint = sha256(`${systemIdentifier ?? 'no-system-identifier'}|${id.databaseOid}|${id.database}`).slice(0, 16);
  const mismatches = [];
  if (id.database !== target.expected.database) mismatches.push('database');
  if (id.sessionUser !== target.expected.user) mismatches.push('user');
  if (target.expected.fingerprint && target.expected.fingerprint !== fingerprint) mismatches.push('fingerprint');
  if (target.expected.serverMajor && Math.floor(Number(id.serverVersionNum) / 10000) !== Number(target.expected.serverMajor)) mismatches.push('serverMajor');
  return { ...id, systemIdentifierAvailable: systemIdentifier !== null, fingerprint, fingerprintBasis: systemIdentifier ? 'system identifier + database oid + name' : 'database oid + name (pg_control_system not granted)', mismatches };
}

export async function privilegePreflight(c, target, ident) {
  const refusals = []; const warnings = []; const facts = {};
  const pg17 = Number(ident.serverVersionNum) >= 170000;
  await roTx(c, async () => {
    const roles = (await c.query(`
      SELECT r.oid::text AS oid, r.rolname, r.rolsuper, r.rolinherit, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls, r.rolcanlogin,
             r.rolname = session_user AS "isSessionRole", pg_has_role(session_user, r.oid, 'USAGE') AS inherited
        FROM pg_roles r WHERE pg_has_role(session_user, r.oid, 'MEMBER') ORDER BY r.rolname`)).rows;
    facts.reachableRoles = roles.map((r) => ({ name: r.rolname, session: r.isSessionRole, inherited: r.inherited, predefined: r.rolname.startsWith('pg_') }));
    for (const r of roles) {
      for (const [attr, code] of [['rolsuper', 'SUPERUSER'], ['rolcreaterole', 'CREATEROLE'], ['rolcreatedb', 'CREATEDB'], ['rolreplication', 'REPLICATION'], ['rolbypassrls', 'BYPASSRLS']]) {
        if (r[attr]) refusals.push({ code: `ROLE_${code}`, role: r.rolname, via: r.isSessionRole ? 'session role' : (r.inherited ? 'inherited membership' : 'SET ROLE membership') });
      }
      if (r.rolname.startsWith('pg_') && !ALLOWED_PREDEFINED.has(r.rolname)) refusals.push({ code: 'PREDEFINED_ROLE_NOT_READ_ONLY', role: r.rolname });
      if (target.applicationRoles.includes(r.rolname)) refusals.push({ code: 'APPLICATION_ROLE_NOT_ALLOWED', role: r.rolname, note: 'an application credential is not a substitute for the read-only role' });
    }
    // A superuser session can reach every role and bypasses every privilege: refuse without enumerating.
    if (roles.some((r) => r.isSessionRole && r.rolsuper)) { facts.reachableRoles = facts.reachableRoles.filter((r) => r.session); return; }
    const roleOids = roles.map((r) => r.oid);
    const nameOf = new Map(roles.map((r) => [r.oid, r.rolname]));

    // Database: ownership, CREATE, TEMPORARY (also what PUBLIC holds).
    const db = (await c.query(`
      SELECT d.datdba::text AS owner, pg_get_userbyid(d.datdba) AS "ownerName",
             (SELECT array_agg(a.privilege_type ORDER BY 1) FROM aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a WHERE a.grantee = 0) AS "publicPrivileges"
        FROM pg_database d WHERE d.datname = current_database()`)).rows[0];
    facts.databasePublicPrivileges = db.publicPrivileges ?? [];
    for (const oid of roleOids) {
      if (oid === db.owner) refusals.push({ code: 'DATABASE_OWNER', role: nameOf.get(oid) });
      const p = (await c.query(`SELECT has_database_privilege($1::oid, current_database(), 'CREATE') AS "create", has_database_privilege($1::oid, current_database(), 'TEMPORARY') AS temp`, [oid])).rows[0];
      if (p.create) refusals.push({ code: 'DATABASE_CREATE', role: nameOf.get(oid) });
      if (p.temp && !warnings.some((w) => w.code === 'DATABASE_TEMPORARY')) warnings.push({ code: 'DATABASE_TEMPORARY', note: `temporary tables can be created${(db.publicPrivileges ?? []).includes('TEMPORARY') ? ' (granted to PUBLIC by default)' : ''}; unusable inside the read-only transactions this toolkit uses` });
    }

    // Schemas: ownership and CREATE (with PUBLIC attribution).
    const schemas = (await c.query(`
      SELECT n.oid::text AS oid, n.nspname, n.nspowner::text AS owner,
             EXISTS (SELECT 1 FROM aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'CREATE') AS "publicCreate"
        FROM pg_namespace n WHERE ${SYSTEM_SCHEMA} ORDER BY n.nspname`)).rows;
    facts.schemas = schemas.map((s) => s.nspname);
    for (const s of schemas) {
      for (const oid of roleOids) {
        if (oid === s.owner) refusals.push({ code: 'SCHEMA_OWNER', role: nameOf.get(oid), schema: s.nspname });
        const can = (await c.query(`SELECT has_schema_privilege($1::oid, $2::oid, 'CREATE') AS v`, [oid, s.oid])).rows[0].v;
        if (can && !refusals.some((r) => r.code === 'SCHEMA_CREATE' && r.schema === s.nspname) && !warnings.some((w) => w.schema === s.nspname)) {
          const onlyPublic = s.publicCreate && s.nspname === 'public' && target.acknowledge.publicSchemaCreateFromPublic === true;
          if (onlyPublic) warnings.push({ code: 'SCHEMA_CREATE_FROM_PUBLIC_ACKNOWLEDGED', schema: s.nspname, note: 'CREATE on schema public is held by PUBLIC (PostgreSQL < 15 default). Acknowledged in the target file; every statement still runs in a read-only transaction. Reported as an item 7 finding.' });
          else refusals.push({ code: 'SCHEMA_CREATE', role: nameOf.get(oid), schema: s.nspname, viaPublic: s.publicCreate });
        }
      }
    }

    // Relations: ownership and write privileges, effective (inheritance + PUBLIC included).
    const writeTable = ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', ...(pg17 ? ['MAINTAIN'] : [])]
      .map((p) => `has_table_privilege($1::oid, c.oid, '${p}')`).join(' OR ');
    const rel = { relations: 0, selectable: 0 };
    for (const oid of roleOids) {
      const rows = (await c.query(`
        SELECT n.nspname || '.' || c.relname AS rel, c.relkind::text AS kind,
               pg_has_role($1::oid, c.relowner, 'MEMBER') AS owner,
               CASE WHEN c.relkind IN ('r','p','v','m','f') THEN (${writeTable}) ELSE false END AS "tableWrite",
               CASE WHEN c.relkind IN ('r','p','v','m','f') THEN (has_any_column_privilege($1::oid, c.oid, 'INSERT') OR has_any_column_privilege($1::oid, c.oid, 'UPDATE') OR has_any_column_privilege($1::oid, c.oid, 'REFERENCES')) ELSE false END AS "columnWrite",
               CASE WHEN c.relkind = 'S' THEN (has_sequence_privilege($1::oid, c.oid, 'UPDATE') OR has_sequence_privilege($1::oid, c.oid, 'USAGE')) ELSE false END AS "sequenceWrite",
               CASE WHEN c.relkind IN ('r','p','v','m','f') THEN has_table_privilege($1::oid, c.oid, 'SELECT') ELSE false END AS "canSelect",
               EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0 AND a.privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','USAGE')) AS "publicWrite"
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE ${SYSTEM_SCHEMA} AND c.relkind IN ('r','p','v','m','f','S')`, [oid])).rows;
      if (oid === roleOids.find((o) => nameOf.get(o) === ident.sessionUser)) { rel.relations = rows.length; rel.selectable = rows.filter((r) => r.canSelect).length; }
      const owned = rows.filter((r) => r.owner); const tw = rows.filter((r) => r.tableWrite || r.columnWrite); const sw = rows.filter((r) => r.sequenceWrite);
      if (owned.length) refusals.push({ code: 'RELATION_OWNER', role: nameOf.get(oid), count: owned.length, examples: owned.slice(0, 5).map((r) => r.rel) });
      if (tw.length) refusals.push({ code: 'TABLE_WRITE_PRIVILEGE', role: nameOf.get(oid), count: tw.length, viaPublic: tw.filter((r) => r.publicWrite).length, examples: tw.slice(0, 5).map((r) => r.rel) });
      if (sw.length) refusals.push({ code: 'SEQUENCE_WRITE_PRIVILEGE', role: nameOf.get(oid), count: sw.length, examples: sw.slice(0, 5).map((r) => r.rel) });
    }
    facts.relations = rel;

    // Functions: ownership and executable SECURITY DEFINER functions.
    for (const oid of roleOids) {
      const f = (await c.query(`
        SELECT count(*) FILTER (WHERE pg_has_role($1::oid, p.proowner, 'MEMBER'))::int AS owned,
               count(*) FILTER (WHERE p.prosecdef AND has_function_privilege($1::oid, p.oid, 'EXECUTE'))::int AS "secdefExecutable"
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ${SYSTEM_SCHEMA}`, [oid])).rows[0];
      if (f.owned) refusals.push({ code: 'FUNCTION_OWNER', role: nameOf.get(oid), count: f.owned });
      if (f.secdefExecutable) refusals.push({ code: 'SECURITY_DEFINER_EXECUTE', role: nameOf.get(oid), count: f.secdefExecutable });
    }

    // Read-only enforcement: the session (set by this toolkit) and the role default (recommended).
    const s = (await c.query(`
      SELECT current_setting('default_transaction_read_only') AS "sessionDefault",
             EXISTS (SELECT 1 FROM pg_db_role_setting rs, unnest(rs.setconfig) cfg
                      WHERE rs.setrole = (SELECT oid FROM pg_roles WHERE rolname = session_user)
                        AND rs.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
                        AND lower(cfg) IN ('default_transaction_read_only=on','default_transaction_read_only=true','default_transaction_read_only=1')) AS "roleDefault",
             (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${SYSTEM_SCHEMA} AND c.relrowsecurity) AS "rlsTables"`)).rows[0];
    facts.readOnly = { sessionDefaultReadOnly: s.sessionDefault === 'on', roleDefaultReadOnly: s.roleDefault, everyQueryInReadOnlyTransaction: true, inRecovery: ident.inRecovery };
    facts.rlsTables = s.rlsTables;
    if (s.sessionDefault !== 'on') refusals.push({ code: 'SESSION_NOT_READ_ONLY' });
    if (!s.roleDefault) warnings.push({ code: 'ROLE_DEFAULT_NOT_READ_ONLY', note: 'recommended: ALTER ROLE <read-only role> SET default_transaction_read_only = on (an operator change, not made by this toolkit)' });
  }, { timeoutMs: target.statementTimeoutMs });
  if (facts.relations && facts.relations.relations > 0 && facts.relations.selectable === 0) warnings.push({ code: 'NO_SELECT_PRIVILEGE', note: 'the role can read no application relation; most items will be BLOCKED' });
  return { verdict: refusals.length ? 'REFUSED' : 'ACCEPTED', refusals, warnings, facts };
}
