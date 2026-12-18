/**
 * Scrubbing for error events before they leave the app.
 *
 * Removes, in order:
 *  - keys that can hold secrets or payloads: cookies, authorization, CSRF and session tokens,
 *    request and response bodies, XDR, signatures, passwords (matched by name, at any depth);
 *  - Stellar XDR blobs in strings (base64 envelopes starting with "AAAA");
 *  - full Stellar account and contract addresses (kept only as G…abcd / C…abcd);
 *  - bearer tokens in strings;
 *  - URL query strings and fragments, and the one-time intent id in `/fund/<id>`.
 *
 * This runs on every event regardless of configuration. It is a last line of defence, not a
 * reason to stop being careful at the call site.
 */

const SENSITIVE_KEY = /cookie|authori[sz]ation|csrf|xsrf|token|secret|password|session|signature|xdr|envelope|body|data|payload|response|request/i;
const MAX_DEPTH = 8;
const XDR_BLOB = /AAAA[A-Za-z0-9+/]{40,}={0,2}/g;
const STELLAR_ADDRESS = /\b([GC])[A-Z2-7]{55}\b/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const URL_LIKE = /https?:\/\/[^\s"'<>]+/g;

export function scrubUrl(raw: string): string {
  let url: URL | null = null;
  try {
    url = new URL(raw, 'http://placeholder.invalid');
  } catch {
    return raw.split(/[?#]/)[0].replace(/\/fund\/[^/]+/, '/fund/[intentId]');
  }
  const isAbsolute = /^https?:\/\//i.test(raw);
  const path = url.pathname.replace(/\/fund\/[^/]+/, '/fund/[intentId]');
  return isAbsolute ? `${url.origin}${path}` : path;
}

export function scrubString(value: string): string {
  return value
    .replace(URL_LIKE, (match) => scrubUrl(match))
    .replace(XDR_BLOB, '[redacted-xdr]')
    .replace(STELLAR_ADDRESS, (match) => `${match[0]}…${match.slice(-4)}`)
    .replace(BEARER, 'Bearer [redacted]');
}

function scrubAt(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return '[truncated]';
  if (typeof value === 'string') return scrubString(value);
  if (Array.isArray(value)) return value.map((item) => scrubAt(item, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) continue;
      out[key] = scrubAt(child, depth + 1);
    }
    return out;
  }
  return value;
}

/** Returns a scrubbed deep copy. The input is not modified. */
export function scrubEvent<T>(event: T): T {
  return scrubAt(event, 0) as T;
}
