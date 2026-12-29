import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Tx } from './access';
import { references } from './references';

// A single edge, never a public delete API. Call only inside the parent
// transaction after locking the parent FOR UPDATE, applying F-2 and validating
// ownership of each affected child. A nested cascade needs its own service.
// The AO client admits only the reviewed stage operations in the live module.
const rules = new Map(
  references()
    .filter((r) => r.rule !== 'RETAIN')
    .map((r) => [r.key, r]),
);
export async function applyDependentAction(
  tx: Tx,
  key: string,
  parentTable: string,
  parentId: string,
  authorizedRows: number,
) {
  const r = rules.get(key);
  if (
    !r ||
    r.parents.length !== 1 ||
    r.parents[0] !== parentTable ||
    !parentId ||
    !Number.isSafeInteger(authorizedRows) ||
    authorizedRows < 0 ||
    !/^[a-z_]+$/.test(r.child) ||
    !/^[a-zA-Z0-9_]+$/.test(r.col)
  )
    throw new ConflictException('Unreviewed relationship');
  const table = Prisma.raw('"' + r.child + '"');
  const column = Prisma.raw('"' + r.col + '"');
  const ref = Prisma.sql`${column}=${parentId}`;
  if (r.rule === 'RESTRICT') {
    const used = await tx.$queryRaw<unknown[]>(
      Prisma.sql`SELECT 1 FROM ${table} WHERE ${ref} LIMIT 1 FOR SHARE`,
    );
    if (used.length || authorizedRows !== 0) throw new ConflictException('Parent is referenced');
    return;
  }
  if (r.rule !== 'CASCADE' && r.rule !== 'SET NULL') throw new ConflictException('Unreviewed action');
  const changed = await tx.$executeRaw(
    r.rule === 'CASCADE'
      ? Prisma.sql`DELETE FROM ${table} WHERE ${ref}`
      : Prisma.sql`UPDATE ${table} SET ${column}=NULL WHERE ${ref}`,
  );
  if (changed !== authorizedRows) throw new ConflictException('Dependent set changed');
}
