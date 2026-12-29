import { rehearsalClients } from './ao/entry-context';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe, Catch, ArgumentsHost, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { I18nExceptionFilter } from './common/i18n/i18n-exception.filter';
import { validationExceptionFactory } from './common/errors/validation-exception.factory';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module';
import * as express from 'express';
import { join } from 'path';
import { mkdirSync } from 'fs';
import { Client } from 'pg';
import { resolvePoolSsl } from '../prisma/pg-ssl';
import { ConfigModule } from '@nestjs/config';
import { AuthConfigError, getAuthConfig } from './auth/auth-config';
import { isStaticallyServable } from './common/storage/storage-asset-policy';
import { ConfidentialLocatorInterceptor } from './common/interceptors/confidential-locator.interceptor';
import { sanitizeLocators } from './common/storage/confidential-locators';
import { runReadOnlyReadiness, summarizeFailures, summarizePending } from './schema/schema-readiness';

// Same TLS policy as every other database connection (prisma/pg-ssl.ts).
const resolveStartupSsl = resolvePoolSsl;

/**
 * Phase 7A (L-1): READ-ONLY schema readiness gate, run before the server
 * listens. The application does not migrate and executes no DDL at start-up
 * (the former runStartupMigrations / PrismaService heal statements are the
 * controlled migration saas_p7a_1_startup_schema_consolidation, applied by
 * scripts/release/release-migrate.mjs). A database that is not exactly at
 * this release's schema stops the start with exit code 1. No bypass.
 */
type AoServer = Awaited<ReturnType<typeof import('./ao/release').startRelease>>;
async function assertSchemaReady(): Promise<boolean | AoServer> {
  const logger = new Logger('SchemaReadiness');
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: resolveStartupSsl(process.env.DATABASE_URL),
    application_name: 'tempworks-schema-readiness',
  });
  try {
    await client.connect();
    const result = await runReadOnlyReadiness(client);
    // An AO catalog can never fall back to a writable development client.
    const marker = (await client.query(`SELECT to_regclass('public.release_compatibility_epochs') IS NOT NULL
      OR to_regclass('public.release_migration_history') IS NOT NULL AS present`)).rows[0].present;
    if (marker) {
      try {
        const { startRelease } = await import('./ao/release');
        return await startRelease(client, result.failures.map(f => f.code + ' ' + f.object), getAuthConfig());
      } catch (error) {
        const reason = error instanceof Error && /^AO_[A-Z_]+$/.test(error.message) ? error.message : 'AO_STARTUP';
        logger.error(`AO-1 admission refused (${reason}). No schema changes were made.`);
        return false;
      }
    }
    if (!result.ready) {
      logger.error(
        `Database schema is NOT ready for this release (${result.failures.length} problem(s)): ${summarizeFailures(result)}. `
        + 'The server will not start. Check the approved release manifest. No automatic migrations.',
      );
      return false;
    }
    logger.log(`Schema ready: ${result.notes.migrations} migrations verified, ${result.notes.checkedTables} tables checked (read-only).`);
    // Doc 100 (F-9): approved historical foreign-key exceptions that are still NOT VALID.
    // Readiness has verified each one against its approved exception record (any other
    // unvalidated constraint or unrecorded violation stops the start above); they are
    // reported here as pending — never as validated — in one structured warning.
    const pending = summarizePending(result);
    if (pending) logger.warn(JSON.stringify(pending));
    return true;
  } catch (err: any) {
    // Connection / catalog errors are reported without the URL or credentials.
    logger.error(`Schema readiness check could not run: ${String(err?.code ?? '')} ${String(err?.message ?? err).replace(/postgres(ql)?:\/\/[^\s]+/gi, '[database-url]')}. The server will not start.`);
    return false;
  } finally {
    try { await client.end(); } catch { /* not connected */ }
  }
}

@Catch()
class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    const request = ctx.getRequest();
    const status = exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    let message: string;
    if (exception instanceof HttpException) {
      const res = exception.getResponse();
      if (typeof res === 'string') {
        message = res;
      } else {
        const raw = (res as any).message;
        message = Array.isArray(raw) ? raw.join(', ') : String(raw ?? exception.message);
      }
    } else {
      message = String((exception as any)?.message || exception);
    }

    const logLine = `[${request.method}] ${request.url} → ${status}`;
    if (status >= 500) {
      this.logger.error(logLine);
      this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    } else {
      this.logger.warn(logLine);
    }
    response.status(status).json({ statusCode: status, message, path: request.url });
  }
}

async function bootstrap(rehearsal?: import('./ao/startup').RehearsalClients) {
  // Phase 1.1-A (SEC-23): refuse to start without valid, independent JWT
  // secrets — before any database work. There is no bypass. The .env file
  // (if any) is loaded by ConfigModule first; values are never printed.
  await ConfigModule.envVariablesLoaded;
  try {
    getAuthConfig();
  } catch (err) {
    if (err instanceof AuthConfigError) {
      new Logger('AuthConfig').error(`${err.message}\nThe server will not start. See docs/software2-improvements/18-AUTH-DEPLOYMENT-AND-SAFE-ROLLBACK.md.`);
      process.exitCode = 1;
      return;
    }
    throw err;
  }

  // The standalone entry never supplies these clients. The isolated entry
  // has its own strict physical catalog and per-diagnostic admission checks.
  if (rehearsal) {
    const { startRehearsal } = await import('./ao/startup');
    return startRehearsal(rehearsal, getAuthConfig());
  }

  const admission = await assertSchemaReady();
  if (!admission) {
    process.exitCode = 1;
    return;
  }

  const ao = admission === true ? undefined : admission;
  const app = ao ? ao.app as NestExpressApplication : await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });

  // Preserve the Express 4 query contract for bracketed arrays and nested filters.
  app.set('query parser', 'extended');

  // CORS
  const allowedOrigins = [
    process.env.FRONTEND_URL || 'http://localhost:5173',
    'http://localhost:5173',
    'http://localhost:4173',
    'https://whale-app-j7j64.ondigitalocean.app',
    'https://monkfish-app-dtv2k.ondigitalocean.app',
    'https://tempworksfrontend-gmwe8.ondigitalocean.app',
    'https://careers.tempworks.eu',
  ].filter(Boolean);

  app.enableCors({
    origin: (origin, callback) => {
      // Allow requests with no origin (mobile apps, curl, Swagger)
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      callback(new Error(`CORS: origin ${origin} not allowed`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    // The SPA runs on another origin: let it read download file names.
    exposedHeaders: ['Content-Disposition'],
  });

  if (ao) {
    // The AO composition installs its own stricter validation, writer guard,
    // locator filter and prefix. Never register an unguarded second router.
    try {
      app.enableShutdownHooks();
      const port = Number(process.env.PORT ?? 3000);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('AO_PORT');
      await app.listen(port, port === 0 ? '127.0.0.1' : '0.0.0.0');
      console.log('AO-1 ready ' + JSON.stringify({ port: (app.getHttpServer().address() as import('node:net').AddressInfo).port,
        resolved: ao.diagnostics.resolved, proof: ao.diagnostics.proofDigest }));
    } catch {
      await ao.close();
      process.exitCode = 1;
    }
    return;
  }

  // Global prefix
  app.setGlobalPrefix('api/v1');

  // Global exception logging — emits a uniform { code, message, params }
  // envelope so the frontend can render a localized error.
  app.useGlobalFilters(new I18nExceptionFilter());

  // Phase 1.2 (BD-47): no confidential storage locator (fileUrl / photoUrl /
  // avatarUrl or any confidential storage URL) leaves the API in a JSON body;
  // hasFile / hasPhoto / hasAvatar replace them. Public logos/branding stay.
  app.useGlobalInterceptors(new ConfidentialLocatorInterceptor());
  // Phase 1.3 (REV-040): the same rule for JSON written directly to the
  // response — @Res() handlers, exception filters (error payloads) and any
  // custom serialisation that bypasses the interceptor. Idempotent, so a
  // body already sanitised by the interceptor is unchanged.
  app.use((_req: express.Request, res: express.Response, next: express.NextFunction) => {
    const json = res.json.bind(res);
    res.json = ((body?: unknown) => json(sanitizeLocators(body))) as typeof res.json;
    next();
  });

  // Global validation. The custom `exceptionFactory` produces a coded
  // envelope `{ code: 'VALIDATION.FAILED', fields: [...] }` that the
  // I18nExceptionFilter forwards verbatim, so the frontend can render
  // inline form errors per field with stable codes.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: false,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
      exceptionFactory: validationExceptionFactory,
    }),
  );

  // Serve uploaded files (BACKWARD COMPAT)
  // New uploads go to DigitalOcean Spaces (see common/storage/storage.service.ts).
  // The local `/uploads` route is kept so historical DB rows that still
  // reference `/uploads/<file>` continue to render. Once those rows are
  // migrated to Spaces, this block can be removed alongside the local
  // driver. Avatars subfolder is preserved for the same legacy reason.
  if ((process.env.UPLOAD_STORAGE_DRIVER || 'local') !== 'spaces') {
    mkdirSync(join(process.cwd(), 'uploads', 'avatars'), { recursive: true });
  }
  // Phase 1.1-C (REV-026 / SEC-16) and Phase 1.2 (BD-46): the static route is
  // UNAUTHENTICATED, so it serves only approved public assets (logos,
  // branding). Personal images (photos, avatars, including historical
  // `uploads/avatars` paths), confidential and unrecognised files under
  // ./uploads answer 404 here; personal images are served by the
  // authenticated image routes (doc 32).
  // Authorised API routes read them through StorageService.readStoredFile.
  // No dotfiles, no directory index, no redirects; responses cannot run
  // script (sandboxing CSP, nosniff).
  app.use('/uploads', (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !isStaticallyServable(req.path)) {
      if (req.method === 'HEAD') { res.status(404).end(); return; }
      res.status(404).type('application/json').send(JSON.stringify({ statusCode: 404, code: 'FILE.NOT_FOUND', message: 'Not Found' }));
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; sandbox");
    next();
  }, express.static(join(process.cwd(), 'uploads'), { dotfiles: 'ignore', index: false, redirect: false }));

  // Swagger
  const config = new DocumentBuilder()
    .setTitle('TempWorks Europe API')
    .setDescription('Employee Recruitment & Compliance Management System REST API')
    .setVersion('1.0')
    .addBearerAuth()
    .addTag('Auth', 'Authentication endpoints')
    .addTag('Users', 'User management')
    .addTag('Roles', 'Role and permission management')
    .addTag('Employees', 'Employee management')
    .addTag('Applicants', 'Applicant management')
    .addTag('Applications', 'Application management')
    .addTag('Documents', 'Document management')
    .addTag('Workflow', 'Workflow and stage management')
    .addTag('Agencies', 'Agency management')
    .addTag('Compliance', 'Compliance monitoring')
    .addTag('Reports', 'Reporting and analytics')
    .addTag('Notifications', 'Notification management')
    .addTag('Settings', 'System settings')
    .addTag('Logs', 'Audit logs')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document, {
    swaggerOptions: { persistAuthorization: true },
  });

  // SIGTERM (App Platform redeploy / scale-in) → orderly shutdown: running
  // backups are interrupted cleanly and recorded, schedulers stop, the HTTP
  // server stops accepting connections. Without this Node exits immediately.
  app.enableShutdownHooks();

  const port = process.env.PORT || 3000;
  await app.listen(port);
  console.log(`🚀 TempWorks API running on: http://localhost:${port}/api/v1`);
  console.log(`📚 Swagger docs: http://localhost:${port}/api/docs`);
}
export const ready = bootstrap(rehearsalClients());
