// Restricted to the verified AO projection. No flags or database discovery.
// Private content and termination links have their own authorized writers.
import { ServiceUnavailableException } from '@nestjs/common';
const projected = new WeakSet<object>();
// A client that delegates per call to a projected client (the test fixture's
// rollback reader does) answers this key with true from that client.
const PROJECTED = Symbol.for('tempworks.ao.projected-fields');
export const isAoProjection = (db: object) => projected.has(db) || (db as any)?.[PROJECTED] === true;
function refuse(): never {
  throw new ServiceUnavailableException('AO_SIDE_TABLE_REQUIRED');
}

export function projectFields(db: any) {
  const contract = new Proxy(db.employmentContract, {
    get(delegate, key) {
      const fn = delegate[key];
      if (typeof fn !== 'function') return fn;
      if (
        !['create', 'update', 'findUnique', 'findUniqueOrThrow', 'findFirst', 'findMany'].includes(
          String(key),
        )
      )
        return fn.bind(delegate);
      return async (args: any = {}) => {
        const { include, select, data } = args;
        if (data && ('terminationDocumentId' in data || 'terminationDocument' in data)) refuse();
        if (select && !select.terminationDocumentId && !select.terminationDocument)
          return fn.call(delegate, args);
        const fields = select ? { ...select, id: true } : undefined;
        const relations = include ? { ...include } : undefined;
        if (fields) {
          delete fields.terminationDocument;
          delete fields.terminationDocumentId;
        }
        if (relations) delete relations.terminationDocument;
        const result = await fn.call(delegate, { ...args, include: relations, select: fields });
        async function attach(row: any) {
          if (!row) return row;
          const links =
            await db.$queryRaw`SELECT l."documentId",c."employeeId",l."tenantId",c."tenantId" AS scope,c."documentId" AS original
 FROM employment_contract_termination_links l JOIN employment_contracts c ON c.id=l."contractId"
 WHERE c.id=${row.id}::uuid AND l."unlinkedAt" IS NULL`;
          const link = links[0];
          if (
            links.length > 1 ||
            (link && (!link.scope || link.scope !== link.tenantId || link.original === link.documentId))
          )
            refuse();
          if (!select || select.terminationDocumentId) row.terminationDocumentId = link?.documentId ?? null;
          const nested = include?.terminationDocument ?? select?.terminationDocument;
          if (nested) {
            // Only these metadata fields are consumed by ContractsService. Its
            // document access policy still decides whether they may be returned.
            row.terminationDocument = link
              ? await db.document.findFirst({
                  where: {
                    id: link.documentId,
                    entityType: 'EMPLOYEE',
                    entityId: link.employeeId,
                    tenantId: link.tenantId,
                    deletedAt: null,
                  },
                  select: {
                    id: true,
                    docId: true,
                    name: true,
                    documentTypeId: true,
                    status: true,
                    entityType: true,
                    entityId: true,
                    deletedAt: true,
                  },
                })
              : null;
          }
          if (select && !select.id) delete row.id;
          return row;
        }
        return Array.isArray(result) ? Promise.all(result.map(attach)) : attach(result);
      };
    },
  });
  const notes = new Proxy(db.profileNote, {
    get(delegate, key) {
      const fn = delegate[key];
      if (key === 'create')
        return async (args: any) => {
          if (args.data.isPrivate !== false) refuse();
          const { isPrivate, ...data } = args.data;
          const row = await delegate.create({ ...args, data });
          return { ...row, isPrivate };
        };
      return typeof fn === 'function' ? fn.bind(delegate) : fn;
    },
  });
  const view = new Proxy(
    {},
    {
      get(_, key) {
        if (key === 'employmentContract') return contract;
        if (key === 'profileNote') return notes;
        if (key === PROJECTED) return true;
        const fn = db[key];
        return typeof fn === 'function' ? fn.bind(db) : fn;
      },
    },
  );
  projected.add(view);
  return view as any;
}
