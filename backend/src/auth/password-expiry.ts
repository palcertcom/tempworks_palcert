// A signed-in account whose password has expired may only read its own
// identity, change the password and sign out. Every other route answers 403
// AUTH.PASSWORD_EXPIRED until the password is changed. The check reads the
// stored expiry on every request (JwtStrategy), so it also holds after a
// refresh and for sessions opened before the password expired. The expiry is
// never moved by a login: only a password change or reset sets a new one.
const ALLOWED_WHILE_EXPIRED = new Set(['GET /auth/me', 'POST /auth/change-password', 'POST /auth/logout']);

/** Same rule as the login services: expired once the stored time has passed. */
export function isPasswordExpired(expiresAt: Date | null | undefined, now = Date.now()): boolean {
  return !!expiresAt && expiresAt.getTime() < now;
}

/** True only for the exact method and path of the three allowed routes. */
export function allowedWhileExpired(req: { method?: string; originalUrl?: string; url?: string } | undefined) {
  if (!req) return false;
  const path = String(req.originalUrl ?? req.url ?? '')
    .split('?')[0]
    .replace(/^\/api\/v1(?=\/)/, '')
    .replace(/\/+$/, '');
  return ALLOWED_WHILE_EXPIRED.has(String(req.method ?? '').toUpperCase() + ' ' + path);
}
