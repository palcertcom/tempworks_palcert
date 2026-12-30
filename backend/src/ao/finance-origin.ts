import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Tx, Actor } from './access';
import { requireOne } from './options';

// Called after the employee has been authorized and locked.
export async function financeOrigin(tx: Tx, u: Actor, entityId: string): Promise<string | null> {
  // Conversion archives the source applicant. Lock its identity and
  // attribution without treating it as a live applicant or rewriting it.
  const origins = await tx.$queryRaw<
    any[]
  >`SELECT id,"tenantId","agencyId" FROM applicants WHERE "convertedToEmployeeId"=${entityId} ORDER BY id LIMIT 2 FOR SHARE`;
  if (origins.length > 1) throw new ConflictException('Ambiguous employee origin');
  const p = origins[0];
  if (p) {
    if (p.tenantId && p.tenantId !== u.tenantId) throw new NotFoundException();
    if (p.agencyId) {
      const a = requireOne(
        await tx.$queryRaw<any[]>`SELECT "tenantId" FROM agencies WHERE id=${p.agencyId} FOR SHARE`,
      );
      if (
        (a.tenantId && a.tenantId !== u.tenantId) ||
        (p.tenantId ?? a.tenantId) !== u.tenantId ||
        (!u.agencyIsSystem && u.agencyId !== p.agencyId)
      )
        throw new NotFoundException();
    } else if (p.tenantId !== u.tenantId || !u.agencyIsSystem) throw new NotFoundException();
    return p.id;
  }
  return null;
}
