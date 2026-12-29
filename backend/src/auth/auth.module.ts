import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { APP_GUARD } from '@nestjs/core';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './strategies/jwt.strategy';
import { AUTH_CONFIG, getAuthConfig } from './auth-config';
import { SessionTokensService } from './session-tokens.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { EmailModule } from '../email/email.module';
import { PlatformAdminAccessService } from '../saas/platform-admin/platform-admin-access.service';

@Module({
  imports: [
    PassportModule,
    JwtModule.register({}),
    EmailModule,
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    // Phase 1.1-A (SEC-23): validated secrets; instantiation fails on an
    // invalid configuration. (The unused passport 'jwt-refresh' strategy and
    // its guard were removed: they carried a public default secret.)
    { provide: AUTH_CONFIG, useFactory: getAuthConfig },
    SessionTokensService,
    JwtStrategy,
    JwtAuthGuard,
    RolesGuard,
    PlatformAdminAccessService, // @tenant-reviewed: phase370-platform-admin-jwt-dual-read
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [AuthService, JwtAuthGuard, RolesGuard, JwtModule, AUTH_CONFIG],
})
export class AuthModule {}
