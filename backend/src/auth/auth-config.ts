/**
 * Phase 1.1-A (SEC-23, SEC-27) — single source of authentication configuration.
 *
 * Every signing, verification and refresh-digest secret is read here and
 * nowhere else. The configuration is validated before the application
 * starts (main.ts) and again when the auth module is instantiated, so no
 * code path can run with a missing, weak, placeholder or shared secret.
 *
 * There is intentionally NO switch that relaxes these rules (no "allow
 * insecure defaults" flag, no legacy refresh mode): if the configuration is
 * invalid, the server does not start. Error messages name the variable and
 * the rule it broke, never the value.
 */

export const AUTH_CONFIG = Symbol('AUTH_CONFIG');

/** Token-format constants. Changing them invalidates every issued token. */
export const JWT_ALGORITHM = 'HS256' as const;
export const JWT_ISSUER = 'tempworks-api';
export const ACCESS_TOKEN_AUDIENCE = 'tempworks-web';
export const REFRESH_TOKEN_AUDIENCE = 'tempworks-refresh';
export const ACCESS_TOKEN_TYPE = 'access';
export const REFRESH_TOKEN_TYPE = 'refresh';

/** Minimum secret length in characters (256 bits of hex, 192+ bits of base64). */
export const MIN_SECRET_LENGTH = 32;
/** A secret with fewer distinct characters than this is a repeated pattern. */
export const MIN_DISTINCT_CHARACTERS = 10;

export const SECRET_VARIABLES = {
  accessSecret: 'JWT_SECRET',
  refreshSecret: 'JWT_REFRESH_SECRET',
  refreshDigestSecret: 'JWT_REFRESH_DIGEST_SECRET',
  // Phase 7A (REV-075): signs bulk financial preview tokens. Independent of
  // every token secret, so a token key never authorizes a financial batch.
  financePreviewSecret: 'FINANCE_PREVIEW_SECRET',
} as const;

/**
 * Values that are public (they appear in this repository or in common
 * templates). A secret equal to, or containing, one of these is rejected.
 */
const KNOWN_PLACEHOLDER_FRAGMENTS = [
  'default-secret-change-in-prod',
  'default-refresh-secret-change-in-prod',
  'your-super-secret-jwt-key-change-in-production',
  'your-super-secret-refresh-key-change-in-production',
  'change-in-prod',
  'change-in-production',
  'changeme',
  'change-me',
  'replace-me',
  'your-super-secret',
  'placeholder',
  'ci-only-secret',
  'ci-only-refresh',
  'container-test-only',
];

const DURATION = /^[1-9]\d*(ms|s|m|h|d)?$/;

// Keep duration strings intact. A bare numeric string has different JWT
// expiry semantics from a number, so conversion here would change lifetimes.
type TokenDuration = `${number}${'' | 'ms' | 's' | 'm' | 'h' | 'd'}`;

function isTokenDuration(value: string): value is TokenDuration {
  return DURATION.test(value);
}

export interface AuthConfig {
  readonly accessSecret: string;
  readonly refreshSecret: string;
  readonly refreshDigestSecret: string;
  readonly financePreviewSecret: string;
  readonly accessExpiresIn: TokenDuration;
  readonly refreshExpiresIn: TokenDuration;
}

export class AuthConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid authentication configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'AuthConfigError';
  }
}

function secretProblems(name: string, value: string | undefined): string[] {
  if (value === undefined || value === '') return [`${name} is not set`];
  const problems: string[] = [];
  if (value !== value.trim()) problems.push(`${name} has leading or trailing whitespace`);
  if (value.length < MIN_SECRET_LENGTH) problems.push(`${name} is shorter than ${MIN_SECRET_LENGTH} characters`);
  if (new Set(value).size < MIN_DISTINCT_CHARACTERS) problems.push(`${name} has fewer than ${MIN_DISTINCT_CHARACTERS} distinct characters`);
  const lower = value.toLowerCase();
  if (KNOWN_PLACEHOLDER_FRAGMENTS.some((p) => lower.includes(p))) problems.push(`${name} is or contains a known public placeholder value`);
  return problems;
}

/**
 * Reads and validates the configuration. Throws AuthConfigError listing
 * every problem found (variable names and rules only).
 */
export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const problems: string[] = [];
  const values = {} as Record<keyof typeof SECRET_VARIABLES, string>;
  for (const [key, name] of Object.entries(SECRET_VARIABLES) as [keyof typeof SECRET_VARIABLES, string][]) {
    const v = env[name];
    problems.push(...secretProblems(name, v));
    values[key] = v ?? '';
  }
  // Independence: no secret may be reused for another purpose.
  const entries = Object.entries(SECRET_VARIABLES) as [keyof typeof SECRET_VARIABLES, string][];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = values[entries[i][0]]; const b = values[entries[j][0]];
      if (a && b && a.trim().toLowerCase() === b.trim().toLowerCase()) {
        problems.push(`${entries[i][1]} and ${entries[j][1]} must be different secrets`);
      }
    }
  }
  const accessExpiresIn = env.JWT_ACCESS_EXPIRES_IN || '15m';
  const refreshExpiresIn = env.JWT_REFRESH_EXPIRES_IN || '7d';
  const validAccess = isTokenDuration(accessExpiresIn);
  const validRefresh = isTokenDuration(refreshExpiresIn);
  if (!validAccess) problems.push('JWT_ACCESS_EXPIRES_IN is not a valid duration (e.g. 15m, 8h)');
  if (!validRefresh) problems.push('JWT_REFRESH_EXPIRES_IN is not a valid duration (e.g. 7d)');

  if (problems.length || !validAccess || !validRefresh) throw new AuthConfigError(problems);
  return Object.freeze({
    accessSecret: values.accessSecret,
    refreshSecret: values.refreshSecret,
    refreshDigestSecret: values.refreshDigestSecret,
    financePreviewSecret: values.financePreviewSecret,
    accessExpiresIn,
    refreshExpiresIn,
  });
}

let cached: AuthConfig | undefined;

/** Validated configuration for the running process (validated once). */
export function getAuthConfig(): AuthConfig {
  if (!cached) cached = loadAuthConfig();
  return cached;
}
