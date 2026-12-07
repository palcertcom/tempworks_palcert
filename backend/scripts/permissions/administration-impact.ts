#!/usr/bin/env ts-node
// ─────────────────────────────────────────────────────────────────────────────
// administration-impact.ts — Phase 7A-RBAC REV-082 §4: LOCAL-ONLY, read-only
// impact report of a role-permission change on tenant administration.
//
//   npx ts-node --transpile-only scripts/permissions/administration-impact.ts \
//     --url=<postgres url> --local-only [--allow-db=<name>] \
//     (--change-set=<file> | --entry=<GRANT|REVOKE>:<role name>:<permission> ...)
//
// It answers: which ACTIVE companies would be left WITHOUT an active
// administrator (canonical D-01 definition, src/tenants/tenant-admin-
// invariant.ts — the same code the API enforces) if these grants changed.
// The entries are applied inside ONE transaction that is ALWAYS rolled back:
// nothing is written, no history, no audit. It never applies a change set
// and is not an approval. It is a PREVIEW only: since PD-REV082-01 (approved
// 2026-12-07, doc 88) the Roles UI and permission-core.applyChangeSet refuse,
// in their own transaction, any change that would leave a previously
// administered active company without an administrator — this report is
// never a substitute for that enforcement. Local-only: it simulates writes
// (rolled back) and is NOT a read-only operational-assessment tool; it must
// not be run against production (doc 74, Phase 7B).
//
// Guards: the permission-admin guards (--local-only, NODE_ENV != production,
// loopback host, disposable database name, loopback server).
// Exit: 0 OK (JSON on stdout), 1 refused/failed, 2 usage.
// ─────────────────────────────────────────────────────────────────────────────
/* eslint-disable no-console */
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { activeTenantsWithoutAdministrator } from '../../src/tenants/tenant-admin-invariant';

type Entry = { operation: 'GRANT' | 'REVOKE'; role: { id?: string; name?: string }; permission: { name: string } };

const BACKEND = resolve(__dirname, '..', '..');
const esm = new Function('p', 'return import(p)') as (p: string) => Promise<any>;

class RolledBack extends Error {
  constructor(readonly report: Record<string, unknown>) { super('rolled back'); }
}

function parseEntry(raw: string): Entry {
  const a = raw.indexOf(':');
  const b = raw.indexOf(':', a + 1);
  const op = raw.slice(0, a);
  if (a < 0 || b < 0 || (op !== 'GRANT' && op !== 'REVOKE')) throw Object.assign(new Error('USAGE'), { usage: `bad --entry ${raw}` });
  return { operation: op, role: { name: raw.slice(a + 1, b) }, permission: { name: raw.slice(b + 1) } };
}

export async function administrationImpact(o: { url: string; localOnly: boolean; allowDb?: string; entries: Entry[]; env?: NodeJS.ProcessEnv }) {
  const { checkEnvironmentStatic } = await esm(join(BACKEND, 'scripts', 'saas', 'migrate', 'guarded-executor.mjs'));
  const { database } = checkEnvironmentStatic({ url: o.url, localOnly: o.localOnly, allowDb: o.allowDb, env: o.env ?? process.env });
  const pool = new Pool({ connectionString: o.url, max: 2 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool as any) });
  try {
    const live: Array<{ db: string; addr: string | null }> = await prisma.$queryRaw`SELECT current_database() AS db, host(inet_server_addr()) AS addr`; // @tenant-reviewed: phase7a-rbac REV-082 impact tool guard (no tenant data)
    if (live[0]?.db !== database) throw Object.assign(new Error('CONNECTED_DATABASE_MISMATCH'), { code: 'CONNECTED_DATABASE_MISMATCH' });
    if (!(live[0]?.addr === null || ['127.0.0.1', '::1'].includes(live[0]?.addr ?? ''))) throw Object.assign(new Error('NON_LOOPBACK_SERVER'), { code: 'NON_LOOPBACK_SERVER' });
    try {
      await prisma.$transaction(async (tx: any) => {
        const before = await activeTenantsWithoutAdministrator(tx);
        const applied: Array<Record<string, unknown>> = [];
        for (const e of o.entries) {
          const role = await tx.role.findFirst({ where: { deletedAt: null, ...(e.role.id ? { id: e.role.id } : { name: e.role.name }) }, select: { id: true, name: true } });
          const perm = await tx.permission.findUnique({ where: { name: e.permission.name }, select: { id: true } });
          if (!role || !perm) { applied.push({ ...e, effective: false, reason: !role ? 'ROLE_NOT_FOUND' : 'PERMISSION_NOT_REGISTERED' }); continue; }
          if (e.operation === 'REVOKE') {
            const d = await tx.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: perm.id } }); // @tenant-reviewed: phase7a-rbac REV-082 impact simulation (always rolled back)
            applied.push({ operation: 'REVOKE', role: role.name, permission: e.permission.name, effective: d.count > 0 });
          } else {
            const c = await tx.rolePermission.createMany({ data: [{ roleId: role.id, permissionId: perm.id }], skipDuplicates: true }); // @tenant-reviewed: phase7a-rbac REV-082 impact simulation (always rolled back)
            applied.push({ operation: 'GRANT', role: role.name, permission: e.permission.name, effective: c.count > 0 });
          }
        }
        const after = await activeTenantsWithoutAdministrator(tx);
        throw new RolledBack({
          tool: 'administration-impact', outcome: 'OK', database, rolledBack: true, entries: applied,
          tenantsWithoutAdministratorBefore: before,
          tenantsLeftWithoutAdministrator: after.filter((t) => !before.includes(t)),
        });
      }, { timeout: 120000 });
    } catch (err) {
      if (err instanceof RolledBack) return err.report;
      throw err;
    }
    throw new Error('unreachable: the impact transaction must roll back');
  } finally {
    await prisma.$disconnect();
    await pool.end().catch(() => undefined);
  }
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const val = (n: string) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const all = (n: string) => argv.filter((a) => a.startsWith(`--${n}=`)).map((a) => a.slice(n.length + 3));
  (async () => {
    let entries: Entry[];
    try {
      const file = val('change-set');
      entries = file ? (JSON.parse(readFileSync(file, 'utf8')).entries ?? []) : all('entry').map(parseEntry);
      if (!entries.length) throw Object.assign(new Error('USAGE'), { usage: 'pass --change-set=<file> or --entry=...' });
    } catch (e: any) {
      console.log(JSON.stringify({ tool: 'administration-impact', outcome: 'USAGE', detail: e?.usage ?? e?.message }));
      process.exit(2);
    }
    try {
      const r = await administrationImpact({ url: val('url') ?? process.env.DATABASE_URL ?? '', localOnly: argv.includes('--local-only'), allowDb: val('allow-db'), entries });
      console.log(JSON.stringify(r, null, 2));
      process.exit(0);
    } catch (e: any) {
      console.log(JSON.stringify({ tool: 'administration-impact', outcome: 'REFUSED', code: e?.code ?? e?.message ?? 'FAILED' }));
      process.exit(1);
    }
  })();
}
