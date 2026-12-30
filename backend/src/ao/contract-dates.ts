import { BadRequestException, ConflictException } from '@nestjs/common';
import { Actor, Tx } from './access';
import { audit, requireOne } from './options';
import { namedWrite } from './client';
export function day(value: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:T.*)?$/.test(value)) throw new BadRequestException();
  const d = new Date(value.slice(0, 10));
  if (!Number.isFinite(+d) || d.toISOString().slice(0, 10) !== value.slice(0, 10))
    throw new BadRequestException();
  return d;
}
export function contractToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: process.env.CONTRACT_STATUS_TZ?.trim() || 'Europe/Bratislava',
  }).formatToParts(new Date());
  const part = (k: string) => parts.find((x) => x.type === k)!.value;
  return day([part('year'), part('month'), part('day')].join('-'));
}
export function contractStatus(start: Date, end: Date | null) {
  const today = contractToday();
  return start > today ? 'UPCOMING' : end && end < today ? 'ENDED' : 'ACTIVE';
}
// Call only after the employee and their owning agency have been authorized.
export async function contractScope(tx: Tx, u: Actor, employee: string) {
  requireOne(
    await tx.$queryRaw<
      object[]
    >`SELECT id FROM employees WHERE id=${employee} AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL) AND "deletedAt" IS NULL FOR UPDATE`,
  );
  const contracts = await tx.$queryRaw<
    {
      id: string;
      startDate: Date;
      endDate: Date | null;
      tenantId: string | null;
      documentId: string | null;
    }[]
  >`SELECT id,"startDate","endDate","tenantId","documentId" FROM employment_contracts WHERE "employeeId"=${employee} AND "deletedAt" IS NULL ORDER BY "startDate" DESC,"createdAt" DESC,id FOR UPDATE`;
  if (contracts.some((c) => c.tenantId !== null && c.tenantId !== u.tenantId)) throw new ConflictException();
  return contracts;
}
export async function refreshContract(tx: Tx, u: Actor, employee: string) {
  const [latest] = await contractScope(tx, u, employee);
  const terminate = !!latest?.endDate && latest.endDate < contractToday();
  const n = await namedWrite(
    'employees',
    () =>
      tx.$executeRaw`UPDATE employees SET "contractStartDate"=${latest?.startDate ?? null},"contractEndDate"=${latest?.endDate ?? null},status=CASE WHEN ${terminate} THEN 'TERMINATED'::"EmployeeStatus" ELSE status END,"updatedAt"=now() WHERE id=${employee} AND "deletedAt" IS NULL AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL)`,
  );
  if (n !== 1) throw new ConflictException();
  await audit(tx, u, terminate ? 'EMPLOYEE_CONTRACT_ENDED' : 'EMPLOYEE_CONTRACT_DATES', employee);
}
export async function mirrorEnd(tx: Tx, u: Actor, employee: string, end: Date) {
  const row = (await contractScope(tx, u, employee)).find(
    (c) => c.startDate <= end && (!c.endDate || c.endDate >= end),
  );
  if (!row || Number(row.endDate) === +end) return;
  const n = await namedWrite(
    'history-contract',
    () =>
      tx.$executeRaw`UPDATE employment_contracts SET "endDate"=${end},status=${contractStatus(row.startDate, end)},"updatedAt"=now() WHERE id=${row.id}::uuid AND "employeeId"=${employee} AND "deletedAt" IS NULL AND ("tenantId"=${u.tenantId} OR "tenantId" IS NULL)`,
  );
  if (n !== 1) throw new ConflictException();
  await refreshContract(tx, u, employee);
  await audit(tx, u, 'EMPLOYMENT_CONTRACT_CLOSED', row.id);
}
