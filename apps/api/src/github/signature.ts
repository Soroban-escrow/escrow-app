import { createHmac, timingSafeEqual } from 'node:crypto';

/** GitHub caps webhook payloads at 25 MB; anything larger cannot be a real delivery (#318). */
export const WEBHOOK_BODY_LIMIT = 25 * 1024 * 1024;

/** Cheap shape check, done before the body is read: a request without this can never verify (#318). */
export const hasSignatureHeader = (header: unknown): header is string =>
  typeof header === 'string' && header.startsWith('sha256=') && header.length > 7;

/** Verifies X-Hub-Signature-256 over the raw body in constant time. */
export function verifySignature(secret: string, rawBody: Buffer, header: string | undefined): boolean {
  if (!hasSignatureHeader(header)) return false;
  const given = Buffer.from(header.slice(7), 'hex');
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}
