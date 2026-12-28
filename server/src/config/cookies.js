const ALLOWED_SAMESITE = new Set(['lax', 'strict', 'none']);
const SESSION_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

/**
 * Build consistent cookie options for express-session and res.clearCookie.
 * Defaults to SameSite=Lax in both dev and production (same-origin deployment).
 */
export function getCookieOptions({ includeMaxAge = true } = {}) {
  const isProduction = process.env.NODE_ENV === 'production';
  const rawSameSite = typeof process.env.COOKIE_SAMESITE === 'string'
    ? process.env.COOKIE_SAMESITE.trim().toLowerCase()
    : '';
  const sameSite = ALLOWED_SAMESITE.has(rawSameSite) ? rawSameSite : 'lax';
  // Browsers reject SameSite=None cookies unless Secure is also set.
  const secure = isProduction || sameSite === 'none';

  return {
    httpOnly: true,
    secure,
    sameSite,
    ...(includeMaxAge ? { maxAge: SESSION_MAX_AGE_MS } : {}),
  };
}
