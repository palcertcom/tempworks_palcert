import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

// Cover the direct and parent recycle-bin paths. The legacy layout may have
// no company-tools extension. Never delete rows outside the locked set.
export async function protectArchive(tx: Prisma.TransactionClient, ids: string[]) {
  if (!ids.length) return;
  const rows = await tx.$queryRaw<{ id: string; archivedAt: Date | null }[]>(
    Prisma.sql`SELECT id,"archivedAt" FROM documents WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`,
  );
  if (rows.length !== ids.length || rows.some((r) => r.archivedAt))
    throw new ConflictException('Archived document requires retention review');
  const [db] = await tx.$queryRaw<
    { enabled: boolean }[]
  >`SELECT to_regclass('public.ao_preferences') IS NOT NULL AS enabled`;
  if (db.enabled) {
    const held = await tx.$queryRaw<any[]>(
      Prisma.sql`SELECT 1 FROM ao_preferences WHERE kind='HOLD' AND subject IN (${Prisma.join(ids)}) AND value IS DISTINCT FROM 'false'::jsonb FOR SHARE`,
    );
    if (held.length) throw new ConflictException('Document under legal hold');
  }
}
