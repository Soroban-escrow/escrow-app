/**
 * Security headers for the web app. Pure: the caller passes the environment in, so the same
 * rules are used by next.config.mjs, by src/middleware.ts and by the unit tests.
 *
 * Two places set headers:
 *  - `headerRules` (next.config.mjs) sets the static headers on every route.
 *  - `cspHeaderFor` (src/middleware.ts) sets the Content-Security-Policy per request, because the
 *    script nonce must change on every response.
 *
 * Rules are ordered. Next applies every matching rule in order, so a later rule overrides an
 * earlier header with the same name. The sensitive routes come last for that reason.
 */

/** Routes whose URLs carry one-time identifiers. They must not be cached or leak a referrer. */
export const SENSITIVE_SOURCES = ['/fund/:path*', '/admin', '/admin/:path*'];

/**
 * Content-Security-Policy for one response. Scripts need the per-request nonce, which Next.js
 * copies onto its own inline scripts when the policy is on the request. Styles keep
 * 'unsafe-inline' because Next.js emits inline style attributes that cannot carry a nonce.
 * `connect-src` is 'self' only: the browser calls the API through the same-origin rewrite.
 */
export function contentSecurityPolicy({ nonce, reportUri } = {}) {
  if (!nonce) throw new TypeError('a CSP nonce is required');
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];
  if (reportUri) directives.push(`report-uri ${reportUri}`);
  return directives.join('; ');
}

/** The CSP header for a response: enforced only when CSP_MODE=enforce, otherwise report-only. */
export function cspHeaderFor({ nonce, enforce, reportUri }) {
  return {
    key: enforce ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only',
    value: contentSecurityPolicy({ nonce, reportUri }),
  };
}

/** Static headers for every route. */
export function baseHeaders({ production }) {
  const headers = [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
    { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  ];
  // HSTS on a development host would pin localhost to HTTPS, so it is production only.
  if (production) {
    headers.push({ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' });
  }
  return headers;
}

/** Overrides for routes whose URLs carry one-time identifiers. */
export function sensitiveHeaders() {
  return [
    { key: 'Cache-Control', value: 'no-store' },
    { key: 'Referrer-Policy', value: 'no-referrer' },
  ];
}

/** Next.js `headers()` rules for the given environment. */
export function headerRules(env = {}) {
  const options = { production: env.NODE_ENV === 'production' };
  return [
    { source: '/:path*', headers: baseHeaders(options) },
    ...SENSITIVE_SOURCES.map((source) => ({ source, headers: sensitiveHeaders() })),
  ];
}

/** Reads the CSP settings from the environment. */
export function cspOptionsFrom(env = {}) {
  return {
    enforce: env.CSP_MODE === 'enforce',
    reportUri: env.CSP_REPORT_URI || undefined,
  };
}
