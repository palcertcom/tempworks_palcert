import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expectedBuiltInGrants, grantLinesSha256 } from '../security/fixture/seed-security.mjs';
const require = createRequire(import.meta.url);
const catalog = require('../../prisma/permissions/permission-catalog.json');
const { resolveEffectivePermissions } = require('../../dist/src/auth/tenant-authority');
const { PrismaPg } = require('@prisma/adapter-pg');
const pinned = {
  A: '15d38b6fd6e479151fa7dcfe374181951548816d1b2d12d049c3397e3a4bf988',
  B: '1d19d7e5fd6d10b7d8a4c4b5432021c597e531113c0642cd5dff253d077f6dd7',
};
const explicit = {
  'HR Manager': ['attendance:lock'],
  Finance: ['attendance:create', 'attendance:delete', 'attendance:lock'],
  'System Admin': ['attendance:lock'],
};
export async function roles(NativeClient, dir, url) {
  const result = [];
  const end = new Error('discard synthetic role grants');
  for (const [kind, Client] of [
    ['NEW', NativeClient],
    ['CRB', require(join(dir, 'legacy')).PrismaClient],
  ]) {
    const db = new Client({ adapter: new PrismaPg({ connectionString: url }) });
    try {
      for (const profile of ['A', 'B']) {
        const lines = expectedBuiltInGrants(catalog, profile === 'A' ? explicit : {});
        assert.equal(grantLinesSha256(lines), pinned[profile]);
        await assert.rejects(
          db.$transaction(
            async (tx) => {
              await tx.$executeRaw`INSERT INTO permissions(id,name,module,action)
        SELECT 'test-'||name,name,module,action FROM json_to_recordset(${JSON.stringify(catalog.permissions)}::json)
        as p(name text,module text,action text) ON CONFLICT(name) DO NOTHING`;
              const actual = [];
              for (const role of catalog.roles) {
                const id = 'matrix-' + role.name;
                // These test roles are created and discarded in one lab transaction.
                const [existing] = await tx.$queryRaw`SELECT id FROM roles WHERE name=${role.name}`;
                const roleId = existing?.id ?? id;
                if (!existing)
                  await tx.$executeRaw`INSERT INTO roles(id,name,"updatedAt") VALUES (${roleId},${role.name},now())`;
                else await tx.$executeRaw`DELETE FROM role_permissions WHERE "roleId"=${roleId}`;
                const expected = lines
                  .filter((x) => x.startsWith(role.name + '|'))
                  .map((x) => x.split('|')[1]);
                await tx.$executeRaw`INSERT INTO role_permissions("roleId","permissionId") SELECT ${roleId},id
           FROM permissions WHERE name IN (SELECT json_array_elements_text(${JSON.stringify(expected)}::json))`;
                const effective = await resolveEffectivePermissions(tx, {
                  roleId,
                  roleSource: 'home',
                  agencyId: 'agA',
                });
                assert.deepEqual([...effective].sort(), expected);
                for (const perm of effective) actual.push(role.name + '|' + perm);
              }
              assert.equal(grantLinesSha256(actual.sort()), pinned[profile]);
              result.push({
                kind,
                profile,
                roles: catalog.roles.length,
                permissions: catalog.permissions.length,
                granted: actual.length,
                refused: catalog.roles.length * catalog.permissions.length - actual.length,
                sha256: pinned[profile],
              });
              throw end;
            },
            { timeout: 30000 },
          ),
          (e) => e === end,
        );
      }
    } finally {
      await db.$disconnect();
    }
  }
  return result;
}
