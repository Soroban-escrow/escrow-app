import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signed requests to POST /api/revalidate, which purges cached public reads.
 *
 * The signature is HMAC-SHA256 over `${timestamp}.${body}`, hex encoded. The timestamp is Unix
 * seconds and must fall within the window either side of now. A signature already accepted inside
 * the window is a replay and is rejected. Comparison is constant-time.
 *
 * `seen` maps each accepted signature to the time it was accepted. The verifier prunes entries
 * older than the window on every call, so the map stays bounded by the request rate in one window.
 */

export const REVALIDATE_WINDOW_SECONDS = 300;
const MIN_SECRET_LENGTH = 32;

export type RevalidateRejection = 'missing_secret' | 'bad_timestamp' | 'stale' | 'bad_signature' | 'replay';
export type RevalidateVerdict = { ok: true } | { ok: false; reason: RevalidateRejection };

export function signRevalidateRequest(body: string, timestamp: number, secret: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export function verifyRevalidateRequest(input: {
  body: string;
  timestamp: string | null;
  signature: string | null;
  secret: string | undefined;
  nowSeconds: number;
  seen: Map<string, number>;
}): RevalidateVerdict {
  const { body, timestamp, signature, secret, nowSeconds, seen } = input;
  for (const [sig, acceptedAt] of seen) {
    if (Math.abs(nowSeconds - acceptedAt) > REVALIDATE_WINDOW_SECONDS) seen.delete(sig);
  }

  if (!secret || secret.length < MIN_SECRET_LENGTH) return { ok: false, reason: 'missing_secret' };
  if (timestamp === null || !/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: 'bad_timestamp' };
  const sentAt = Number(timestamp);
  if (Math.abs(nowSeconds - sentAt) > REVALIDATE_WINDOW_SECONDS) return { ok: false, reason: 'stale' };
  if (signature === null || !/^[0-9a-f]{64}$/.test(signature)) return { ok: false, reason: 'bad_signature' };

  const expected = Buffer.from(signRevalidateRequest(body, sentAt, secret), 'hex');
  const given = Buffer.from(signature, 'hex');
  if (!timingSafeEqual(expected, given)) return { ok: false, reason: 'bad_signature' };

  if (seen.has(signature)) return { ok: false, reason: 'replay' };
  seen.set(signature, nowSeconds);
  return { ok: true };
}
