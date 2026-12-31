import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { hasPlatformLevel } from '../auth/tenant-authority';
import { DOCUMENT_ACTION_RULES } from '../documents/document-access.policy';
import { Actor, AoAccess } from './access';
import { lockDocument } from './document-lifecycle';

// Preflight is a filter, not an all-or-nothing mutation. Never catch session,
// membership, role or infrastructure failures outside the per-document check.
export async function archiveSelection(access: AoAccess, user: Actor, ids: string[]) {
  const platform = hasPlatformLevel(user, 'SUPER');
  const actor: Actor = platform ? { ...user, requiredPlatformLevel: 'SUPER' } : user;
  const roles = [...DOCUMENT_ACTION_RULES.download.roles];
  const unique = [...new Set(ids)].sort();
  const allowed: string[] = [];
  // Bound the duration of the AO transaction. No lock spans object storage I/O.
  const size = platform ? 500 : 20;
  for (let i = 0; i < unique.length; i += size) {
    const page = unique.slice(i, i + size);
    const accepted = await access.run(actor, false, 'documents:read', async (tx) => {
      if (platform) {
        // A verified SUPER can read across owners, like GET /:id/file. Keep
        // document-type restrictions and the soft-delete boundary in place.
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT d.id FROM documents d
          JOIN document_types t ON t.id=d."documentTypeId" AND t."deletedAt" IS NULL
          LEFT JOIN document_type_permissions p ON p."documentTypeId"=t.id AND p."roleId"=${actor.roleId}
          WHERE d.id=ANY(${page}::text[]) AND d."deletedAt" IS NULL
            AND (p."roleId" IS NULL OR p."canView" IS TRUE)`;
        return rows.map(r => r.id);
      }
      const visible: string[] = [];
      for (const id of page) {
        try {
          await lockDocument(tx, actor, id, 'download');
          visible.push(id);
        } catch (err) {
          if (!(err instanceof NotFoundException || err instanceof ForbiddenException)) throw err;
        }
      }
      return visible;
    }, roles);
    allowed.push(...accepted);
  }
  if (!allowed.length) throw new NotFoundException();
  return {
    ids: allowed,
    caller: { ...actor, agencyIsSystem: platform },
    // Re-check the live actor after the potentially long storage reads.
    revalidate: () => access.run(actor, false, 'documents:read', async () => undefined, roles),
  };
}
