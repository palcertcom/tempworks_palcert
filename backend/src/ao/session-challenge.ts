import { ForbiddenException, HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Tx } from './access';
import { namedWrite } from './client';

// The caller holds the user lock. Only the current challenge may be consumed.
// No generic updateMany or user-supplied where/data reaches the writer.
export function challengeCommands(tx: Tx, userId: string, membership: string, token?: string) {
  let current: string | undefined, created: string | undefined;
  const deny = (): never => {
    throw new ForbiddenException('AO_CHALLENGE_SCOPE');
  };
  return {
    async findUnique(args: any) {
      const { where } = args;
      if (current && where.id === current)
        return tx.twoFactorChallenge.findUnique({ where: { id: current }, select: { attempts: true } });
      if (!token || where.challenge !== token || current) return deny();
      const record = await tx.twoFactorChallenge.findUnique({
        where: { challenge: token },
        include: { user: { include: { role: true, agency: { select: { id: true, name: true } } } } },
      });
      if (
        !record ||
        record.userId !== userId ||
        (token.includes('.m.') && !token.endsWith('.m.' + membership))
      )
        return null;
      current = record.id;
      return record;
    },
    async count({ where }: any) {
      if (where.userId !== userId || !(where.createdAt?.gt instanceof Date)) return deny();
      return tx.twoFactorChallenge.count({ where: { userId, createdAt: { gt: where.createdAt.gt } } });
    },
    async create({ data }: any) {
      if (
        created ||
        data.userId !== userId ||
        !Number.isSafeInteger(data.attempts) ||
        data.attempts < 0 ||
        data.attempts >= 5 ||
        !/^[a-f0-9]{48}$/.test(data.challenge.split('.')[0]) ||
        ![data.challenge.split('.')[0], data.challenge.split('.')[0] + '.m.' + membership].includes(
          data.challenge,
        )
      )
        return deny();
      const recent = await tx.twoFactorChallenge.count({
        where: { userId, createdAt: { gt: new Date(Date.now() - 15 * 60000) } },
      });
      if (recent >= 5) throw new HttpException('AUTH.TWO_FACTOR_RESEND_LIMIT', 429);
      const id = randomUUID(),
        createdAt = new Date();
      const n = await namedWrite(
        'issue-challenge',
        () => tx.$executeRaw`INSERT INTO two_factor_challenges
      (id,"userId",challenge,"codeHash",attempts,"expiresAt","createdAt")
      VALUES(${id},${userId},${data.challenge},${data.codeHash},${data.attempts},${data.expiresAt},${createdAt})`,
      );
      if (n !== 1) return deny();
      created = id;
      return { id, createdAt, challenge: data.challenge };
    },
    async updateMany({ where, data }: any) {
      if (where.consumedAt !== null) return deny();
      if (
        created &&
        where.userId === userId &&
        where.id?.not === created &&
        data.consumedAt instanceof Date
      ) {
        const count = await namedWrite(
          'two_factor_challenges',
          () => tx.$executeRaw`UPDATE two_factor_challenges SET "consumedAt"=${data.consumedAt}
        WHERE "userId"=${userId} AND id<>${created} AND "consumedAt" IS NULL`,
        );
        return { count };
      }
      if (!current || where.id !== current) return deny();
      if (data.attempts?.increment === 1 && where.attempts?.lt === 5 && where.expiresAt?.gt instanceof Date) {
        const count = await namedWrite(
          'two_factor_challenges',
          () => tx.$executeRaw`UPDATE two_factor_challenges SET attempts=attempts+1
          WHERE id=${current} AND "userId"=${userId} AND "consumedAt" IS NULL AND "expiresAt">clock_timestamp() AND attempts<5`,
        );
        return { count };
      }
      if (!(data.consumedAt instanceof Date)) return deny();
      const count = await namedWrite(
        'two_factor_challenges',
        () => tx.$executeRaw`UPDATE two_factor_challenges SET "consumedAt"=${data.consumedAt}
      WHERE id=${current} AND "userId"=${userId} AND "consumedAt" IS NULL AND "expiresAt">clock_timestamp()`,
      );
      return { count };
    },
  };
}
