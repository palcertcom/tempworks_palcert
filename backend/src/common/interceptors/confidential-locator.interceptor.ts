import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { sanitizeLocators } from '../storage/confidential-locators';

/**
 * Phase 1.2 (BD-47): removes confidential storage locators (fileUrl,
 * photoUrl, avatarUrl and any other confidential `/uploads/…` or storage
 * URL value) from EVERY JSON response, replacing the named fields with
 * hasFile / hasPhoto / hasAvatar. Applied globally (main.ts), so nested
 * relations, list envelopes, audit payloads and new endpoints are covered
 * without per-endpoint code. Streams, files and @Res() handlers are not
 * JSON and are untouched. Error bodies are redacted by I18nExceptionFilter.
 */
@Injectable()
export class ConfidentialLocatorInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    return next.handle().pipe(map((data) => sanitizeLocators(data)));
  }
}
