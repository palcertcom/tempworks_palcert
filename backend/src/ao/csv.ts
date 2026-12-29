import { TRANSACTION_TYPES } from '../finance/constants';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { pilotLayout } from './pilot-layout';
import { Prisma } from '@prisma/client';
import { BulkFinancialService } from '../finance/bulk-financial.service';
import { BulkFinancialConfirmDto, BulkFinancialPreviewDto, MAX_BULK_FINANCE_EMPLOYEES } from '../finance/dto/bulk-financial.dto';
import { takeFinanceKeys, monthOf } from '../finance/finance-payroll-lock';
import { Actor, actor, Tx } from './access';
import { exact, Fields, person, str } from './options';
import { financeScope } from './fence';
import { parent } from './references';
// Deliberately narrow CSV dialect: one homogeneous batch. No silently skipped
// records, descriptions or formulas. Amounts stay decimal strings throughout.
export function parseBatch(input: unknown) {
  if (typeof input !== 'string' || Buffer.byteLength(input) > 64000)
    throw new BadRequestException('Invalid file');
  const lines = input
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n$/, '')
    .split('\n');
  if (
    lines.shift() !== 'employeeId,transactionType,transactionDate,amount,currency' ||
    !lines.length ||
    lines.length > MAX_BULK_FINANCE_EMPLOYEES
  )
    throw new BadRequestException('Invalid header or size');
  const employees = new Set<string>();
  const fields = lines[0].split(',').slice(1);
  for (const line of lines) {
    const [id, ...rest] = line.split(',');
    if (
      rest.length !== 4 ||
      !/^[a-zA-Z0-9][\w-]{0,63}$/.test(id) ||
      employees.has(id) ||
      rest.some((s, i) => s !== fields[i])
    )
      throw new BadRequestException('Duplicate employee, mixed batch or invalid row');
    employees.add(id);
  }
  const [transactionType, transactionDate, amount, currency] = fields;
  if (
    !(TRANSACTION_TYPES as readonly string[]).includes(transactionType) ||
    !/^\d{4}-\d\d-\d\d$/.test(transactionDate) ||
    !/^\d{1,8}(\.\d{1,2})?$/.test(amount) ||
    !/^[A-Z]{3}$/.test(currency)
  )
    throw new BadRequestException();
  return { employeeIds: [...employees].sort(), transactionType, transactionDate, amount, currency };
}
export async function csv(tx: Tx, u: Actor, d: Fields, confirm: boolean) {
  exact(d, confirm ? 'csv previewToken key' : 'csv');
  const input = parseBatch(d.csv);
  return bulk(tx,u,input,confirm ? { idempotencyKey:str(d.key,100),previewToken:str(d.previewToken,160) } : undefined);
}

export async function bulk(tx:Tx, u:Actor, input:BulkFinancialPreviewDto, confirm?:Pick<BulkFinancialConfirmDto,'previewToken'|'idempotencyKey'>){
  const ids=input.employeeIds;
  if ((input.tenantId!=null && input.tenantId!==u.tenantId) || !ids.length || ids.length>MAX_BULK_FINANCE_EMPLOYEES ||
      ids.some(id=>!id.trim() || id.trim()!==id) || new Set(ids).size!==ids.length) throw new BadRequestException();
  const batch={...input,employeeIds:[...ids].sort()};
  const day = new Date(batch.transactionDate + 'T00:00:00Z');
  if (!Number.isFinite(+day) || day.toISOString().slice(0, 10) !== batch.transactionDate)
    throw new BadRequestException();
  const month = monthOf(day);
  for (const employee of batch.employeeIds) {
    await person(tx, u, 'EMPLOYEE', employee);
    const origin = await tx.$queryRaw<
      any[]
    >`SELECT id,"tenantId" FROM applicants WHERE "convertedToEmployeeId"=${employee} FOR SHARE`;
    if (origin.some((o) => o.tenantId !== u.tenantId) || origin.length > 1)
      throw new ConflictException('Ambiguous conversion');
    if (origin.length) await person(tx, u, 'APPLICANT', origin[0].id);
  }
  await parent(tx, u, 'financial_batches.actorId', u.id);
  await parent(tx, u, 'financial_batches.tenantId', u.tenantId);
  await takeFinanceKeys(tx, u.tenantId, batch.employeeIds, [month]);
  const locks = await tx.$queryRaw<any[]>(
    pilotLayout(tx) ? Prisma.sql`SELECT id FROM attendance_locked_periods WHERE year=${month.year} AND month=${month.month}
     AND (("tenantId"=${u.tenantId} AND "employeeId" IS NULL) OR "employeeId" IN (${Prisma.join(batch.employeeIds)})) FOR SHARE` :
    Prisma.sql`SELECT id FROM attendance_period_locks WHERE "releasedAt" IS NULL AND year=${month.year} AND month=${month.month} AND ((scope='TENANT' AND "tenantId"=${u.tenantId}) OR (scope='EMPLOYEE' AND "employeeId" IN (${Prisma.join(batch.employeeIds)}))) FOR SHARE`,
  );
  if (locks.length) throw new ConflictException('Period locked');
  await actor(tx, u, 'finance:bulk-create');
  // Reuse the server-issued, session-bound preview and the existing atomic
  // writer. AO stores actorId as a scalar. Keep the optional name out of the
  // response. The outer transaction also covers the audit and summary.
  const db = new Proxy(tx as any, {
    get(t, key) {
      if (key === '$transaction') return (work: any) => work(t);
      if (key === 'financialBatch')
        return {
          findUnique: (args: any) => t.financialBatch.findUnique(args),
          findFirst: ({ where }: any) =>
            t.financialBatch.findFirst({ where: { ...where, tenantId: u.tenantId, actorId: u.id } }),
        };
      return t[key];
    },
  });
  const service = new BulkFinancialService(db);
  if (!confirm) return service.preview(u, batch);
  const key = str(confirm.idempotencyKey, 100),
    previewToken = str(confirm.previewToken, 160);
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(key)) throw new BadRequestException();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'ao:batch:' + u.id + ':' + key},0))`;
  return financeScope.run({ tenant: u.tenantId, actor: u.id, ids: batch.employeeIds }, () =>
    service.confirm(u, { ...batch, idempotencyKey: key, previewToken } as BulkFinancialConfirmDto),
  );
}
