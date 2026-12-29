import { prisma } from '../lib/prisma';
import { detId, faker, pick } from '../lib/rng';
import type { SeededTenant } from './01-tenants';
import type { SeededAgency } from './03-agencies';

const STATUSES = ['ACTIVE', 'PENDING', 'ON_LEAVE'];
const NATIONALITIES = ['Polish', 'German', 'Romanian', 'Italian', 'Spanish', 'Bulgarian'];

export async function seedEmployees(tenants: SeededTenant[], agencies: SeededAgency[]): Promise<number> {
  let count = 0;
  for (const t of tenants) {
    const tenantAgencies = agencies.filter(a => a.tenantId === t.id);
    for (let i = 0; i < 5; i++) {
      const id = detId('employee', t.slug, String(i));
      const firstName = faker.person.firstName();
      const lastName = faker.person.lastName();
      const agency = pick(tenantAgencies);
      const email = `seed-${t.slug}-emp-${i}@employee.example`;
      // Employee e-mail is unique PER TENANT (employees_tenant_email_unique,
      // saas_phase33); the global unique the Prisma model still declares was
      // dropped by saas_phase34. An `upsert({ where: { email } })` needs that
      // dropped index (ON CONFLICT (email) → 42P10 on a schema installed by
      // release-migrate), so look the row up by the real key instead. The
      // create data is always built, so the faker sequence is unchanged.
      const data = ({
          id,
          firstName, lastName,
          email,
          phone: faker.phone.number({ style: 'international' }),
          nationality: pick(NATIONALITIES),
          status: pick(STATUSES) as any,
          dateOfBirth: faker.date.birthdate({ min: 25, max: 55, mode: 'age' }),
          licenseNumber: i % 2 === 0 ? faker.string.alphanumeric({ length: 10, casing: 'upper' }) : null,
          licenseCategory: i % 2 === 0 ? pick(['B', 'C', 'CE', 'D']) : null,
          agencyId: agency.id,
          tenantId: t.id,
          // Address fields are NOT NULL on Employee — populate with
          // realistic faker values.
          addressLine1: faker.location.streetAddress(),
          city:         faker.location.city(),
          country:      pick(['Germany', 'Poland', 'Italy', 'Romania']),
          postalCode:   faker.location.zipCode(),
          // applicationData mirrors the applicant blob so the same UI
          // can render employee profiles after conversion.
          applicationData: {
            personal: { firstName, lastName },
            passport: { number: faker.string.alphanumeric({ length: 9, casing: 'upper' }) },
          } as any,
        }) as any;
      const existing = await prisma.employee.findFirst({ where: { tenantId: t.id, email } as any, select: { id: true } });
      if (existing) await prisma.employee.update({ where: { id: existing.id }, data: { agencyId: agency.id } as any });
      else await prisma.employee.create({ data });
      count++;
    }
  }
  console.log(`  • employees: ${count} upserted`);
  return count;
}
