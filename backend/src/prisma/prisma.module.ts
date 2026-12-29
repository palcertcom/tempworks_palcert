import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

// Only the separately admitted, loopback AO root supplies this provider.
// The normal AppModule has no provider for it and no configuration switch.
export const AO_LAB_READER = Symbol('AO_LAB_READER');
@Global()
@Module({
  providers: [
    {
      provide: PrismaService,
      inject: [{ token: AO_LAB_READER, optional: true }],
      useFactory: (reader?: PrismaService) => reader ?? new PrismaService(),
    },
  ],
  exports: [PrismaService],
})
export class PrismaModule {}
