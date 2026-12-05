import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool, PoolConfig } from 'pg';

// Same TLS policy as every other database connection (sslmode + optional
// DATABASE_CA_CERT / PGSSLROOTCERT trust anchor) — see prisma/pg-ssl.ts.
import { resolvePoolSsl } from '../../prisma/pg-ssl';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly pool: Pool;
  private readonly logger = new Logger('PrismaService');

  constructor() {
    // Bound the pool size so a hot-reloading dev server (or a few
    // backend instances behind a load balancer) can't exhaust the
    // database's max_connections quota. `pg`'s default is 10 per
    // pool — but every nest hot-reload spins up a fresh Pool, and
    // if the old one wasn't end()ed cleanly its sockets linger in
    // pg's idle pool until the server reaps them. Cap connections,
    // close idle ones aggressively, and fail fast when no slot is
    // available so the request returns a clean 5xx instead of
    // hanging.
    //
    // Default lowered to 5 (was 10) — a DigitalOcean managed
    // Postgres on the smallest tier exposes ~22 total slots with a
    // handful reserved for superuser. With two backend instances +
    // a pgAdmin session that left no headroom and the request log
    // filled with 'Too many database connections opened'. The cap
    // is per backend instance: a single deploy at max=5 uses at
    // most 5 slots even under high concurrency.
    //
    // Override via PG_POOL_MAX / PG_POOL_IDLE_MS when scaling up
    // the DB plan (managed PG production tiers carry 100+ slots).
    const max = Number(process.env.PG_POOL_MAX ?? 5);
    const idleTimeoutMillis = Number(process.env.PG_POOL_IDLE_MS ?? 10_000);
    const connectionTimeoutMillis = Number(process.env.PG_POOL_CONNECT_MS ?? 5_000);
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: resolvePoolSsl(process.env.DATABASE_URL),
      max,
      idleTimeoutMillis,
      connectionTimeoutMillis,
    });
    const adapter = new PrismaPg(pool as any);
    super({ adapter });
    this.pool = pool;
    this.logger.log(`DATABASE_URL: ${process.env.DATABASE_URL?.replace(/:([^:@]+)@/, ':***@')} (pool max=${max}, idleMs=${idleTimeoutMillis}, connectMs=${connectionTimeoutMillis})`);
  }

  async onModuleInit() {
    try {
      await this.$connect();
      this.logger.log('Prisma connected successfully');
    } catch (err) {
      this.logger.error('Prisma $connect failed:', err);
      throw err;
    }
    // Phase 7A (L-1): no schema maintenance at start-up. The former
    // dropPolymorphicFkConstraints() / healAdditiveDrift() statements are
    // the controlled migration saas_p7a_1_startup_schema_consolidation; the
    // server only starts after the read-only readiness check in main.ts.
  }

  async onModuleDestroy() {
    await this.$disconnect();
    await this.pool.end();
  }

  async softDelete(model: string, id: string) {
    return (this as any)[model].update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }
}
