import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db.js';

export const COOKIE = 'se_session';
const DAYS = 30;
const SESSION_LIFETIME_MS = DAYS * 864e5;
const HALF_LIFETIME_MS = SESSION_LIFETIME_MS / 2;
const ONE_DAY_MS = 864e5;
/** #321: lastSeenAt is coarse on purpose, so a busy session writes at most once per interval. */
export const SESSION_SEEN_INTERVAL_MS = 5 * 60e3;
export const SESSION_MAX_AGE_SECONDS = DAYS * 86400;

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
/** The stored (hashed) id of a raw cookie session id; listed sessions carry this id. */
export const storedSessionId = hash;

/** Session ids are stored hashed: a leaked table is not a set of logins. */
export interface SessionOrigin {
  /** Raw request IP; only a coarse prefix is ever stored (#320). */
  ip?: string;
  /** Raw request user agent; trimmed and length-capped before storage (#320). */
  userAgent?: string;
}

/** IPv4 keeps /16, IPv6 keeps the first four hextets, anything else is capped. */
export function coarseIpPrefix(ip: string | undefined): string {
  const raw = (ip ?? '').trim();
  if (!raw) return '';
  if (raw.includes(':')) {
    const parts = raw.replace(/%.+$/, '').split(':');
    return `${parts.slice(0, 4).join(':')}::`;
  }
  const octets = raw.split('.');
  if (octets.length === 4) return `${octets[0]}.${octets[1]}.x.x`;
  return raw.slice(0, 64);
}

export async function createSession(db: Db, userId: string, now = new Date(), origin?: SessionOrigin) {
  const id = randomBytes(32).toString('hex');
  await db.session.create({
    data: {
      id: hash(id), userId,
      expiresAt: new Date(now.getTime() + SESSION_LIFETIME_MS),
      ipPrefix: coarseIpPrefix(origin?.ip),
      userAgent: (origin?.userAgent ?? '').trim().slice(0, 200),
    },
  });
  return { id, maxAgeSeconds: SESSION_MAX_AGE_SECONDS };
}

/** Live sessions of one user, newest first, with the coarse login context (#320) and last use (#321). */
export async function listUserSessions(db: Db, userId: string, now = new Date()) {
  return db.session.findMany({
    where: { userId, expiresAt: { gt: now } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, createdAt: true, lastSeenAt: true, expiresAt: true, ipPrefix: true, userAgent: true },
  });
}

/** Revokes one stored session id, but only when it belongs to the user (#320). */
export const destroyUserSession = (db: Db, id: string, userId: string) =>
  db.session.deleteMany({ where: { id, userId } });

export async function getSessionUser(db: Db, id: string | undefined, now = new Date()) {
  if (!id || !/^[0-9a-f]{64}$/.test(id)) return null;
  const s = await db.session.findUnique({ where: { id: hash(id) }, include: { user: true } });
  if (!s || s.expiresAt <= now) return null;
  return s.user;
}

/**
 * Sliding renewal: extend expiresAt when less than half the lifetime remains,
 * at most once a day, so active sessions don't expire while idle.
 * Returns the new max-age in seconds if the session was renewed, or null otherwise.
 */
export async function renewSessionIfNeeded(db: Db, id: string | undefined, now = new Date()): Promise<number | null> {
  if (!id || !/^[0-9a-f]{64}$/.test(id)) return null;
  const s = await db.session.findUnique({ where: { id: hash(id) } });
  if (!s || s.expiresAt <= now) return null;
  const remaining = s.expiresAt.getTime() - now.getTime();
  const sinceCreated = now.getTime() - s.createdAt.getTime();
  const renew = remaining < HALF_LIFETIME_MS && sinceCreated >= ONE_DAY_MS;
  // #321: piggyback the last-seen time on the read this function already does
  const seenStale = !s.lastSeenAt || now.getTime() - s.lastSeenAt.getTime() >= SESSION_SEEN_INTERVAL_MS;
  if (!renew && !seenStale) return null;
  await db.session.update({
    where: { id: hash(id) },
    data: { lastSeenAt: now, ...(renew ? { expiresAt: new Date(now.getTime() + SESSION_LIFETIME_MS) } : {}) },
  });
  return renew ? SESSION_MAX_AGE_SECONDS : null;
}

export const destroySession = (db: Db, id: string) => db.session.deleteMany({ where: { id: hash(id) } });

/** Delete all sessions for a user (sign out everywhere), or all but the raw session id `keep` (#321). */
export const destroyAllSessions = (db: Db, userId: string, keep?: string) =>
  db.session.deleteMany({ where: keep ? { userId, id: { not: hash(keep) } } : { userId } });

export const csrfToken = (secret: string, sessionId: string) => createHmac('sha256', secret).update(sessionId).digest('hex');
export function csrfValid(secret: string, sessionId: string, given: unknown): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given), b = Buffer.from(csrfToken(secret, sessionId));
  return a.length === b.length && timingSafeEqual(a, b);
}
