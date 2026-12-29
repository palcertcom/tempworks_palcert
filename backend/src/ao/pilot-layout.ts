import { Prisma } from '@prisma/client';
import type { Tx } from './access';

// Per-transaction, never selected by request data or an environment flag.
const fixtures = new WeakSet<Tx>();
export function usePilotLayout(tx: Tx) { fixtures.add(tx); }
export function pilotLayout(tx: Tx) { return fixtures.has(tx); }
export function terminations(tx: Tx) {
  return pilotLayout(tx)
    ? Prisma.sql`(SELECT id AS "contractId", "tenantId","terminationDocumentId" AS "documentId", NULL::timestamp AS "unlinkedAt" FROM employment_contracts WHERE "terminationDocumentId" IS NOT NULL)`
    : Prisma.sql`employment_contract_termination_links`;
}
export function contractKey(tx: Tx, value: string) {
  return pilotLayout(tx) ? Prisma.sql`${value}` : Prisma.sql`${value}::uuid`;
}
