import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PrismaPg } = require('@prisma/adapter-pg');

// Generate off the runtime path. Do not replace the existing application's client.
export async function readProjection(backend, schema, prisma, url) {
  const tmp = mkdtempSync(join(backend, '.ao-lab-'));
  try {
    const path = join(tmp, 'tier-s.prisma');
    writeFileSync(path, schema);
    prisma('generate', '--schema', path);
    const { PrismaClient, Prisma } = require(join(tmp, 'generated-lab-client'));
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const models = Prisma.dmmf.datamodel.models;
    assert.equal(models.length, 111);
    let reads = 0;
    try {
      for (const m of models) {
        const rows = await db[m.name].findMany();
        reads += rows.length;
      }
    } finally {
      await db.$disconnect();
    }
    return { models: models.length, reads };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export async function withApplicationClient(backend, schema, prisma, url, run) {
  const tmp = mkdtempSync(join(backend, '.ao-app-'));
  try {
    const path = join(tmp, 'application.prisma');
    writeFileSync(path, schema);
    prisma('generate', '--schema', path);
    const { PrismaClient, Prisma } = require(join(tmp, 'generated-ao-client'));
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const models = Prisma.dmmf.datamodel.models;
    const expected = require('@prisma/client').Prisma.dmmf.datamodel.models;
    const names = new Set(models.map((m) => m.name));
    for (const old of expected) assert.ok(names.has(old.name), old.name);
    let reads = 0;
    try {
      for (const m of models) {
        const delegate = m.name[0].toLowerCase() + m.name.slice(1);
        const rows = await db[delegate].findMany();
        reads += rows.length;
      }
    } finally {
      await db.$disconnect();
    }
    return {
      ...(await run(PrismaClient, tmp)),
      native: { models: models.length, existing: expected.length, reads },
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
