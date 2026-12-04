/**
 * Phase 1.1-A (SEC-23) — explicit TEST-ONLY auth configuration for the
 * DB harness scripts in this folder, which construct JwtStrategy directly.
 * Three independent random secrets are generated per process and validated
 * by the same rules as production (loadAuthConfig). Never use outside tests.
 */
import { randomBytes } from 'crypto';
import { AuthConfig, loadAuthConfig } from '../../../src/auth/auth-config';

let cfg: AuthConfig | undefined;
export function harnessAuthConfig(): AuthConfig {
  if (!cfg) {
    const r = () => randomBytes(48).toString('base64url');
    cfg = loadAuthConfig({ JWT_SECRET: r(), JWT_REFRESH_SECRET: r(), JWT_REFRESH_DIGEST_SECRET: r() });
  }
  return cfg;
}
