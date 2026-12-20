import Fastify from 'fastify';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { COOKIE, csrfToken, renewSessionIfNeeded, SESSION_SEEN_INTERVAL_MS } from '../src/auth/session.js';
import type { Db } from '../src/db.js';
import { registerApi } from '../src/routes/api.js';

const SECRET = 'c'.repeat(32);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const mine = 'a'.repeat(64), other = 'b'.repeat(64);
const user = { id: 'u1', githubId: 1n, githubLogin: 'me', isAdmin: false };

/** In-memory Session table: just the Prisma calls the session routes make. */
function fakeDb(now = new Date()) {
  const rows = [
    { id: hash(mine), userId: 'u1', createdAt: new Date(now.getTime() - 3600e3), lastSeenAt: now, expiresAt: new Date(now.getTime() + 864e5), ipPrefix: '10.0.x.x', userAgent: 'Firefox' },
    { id: hash(other), userId: 'u1', createdAt: new Date(now.getTime() - 7200e3), lastSeenAt: now, expiresAt: new Date(now.getTime() + 864e5), ipPrefix: '10.1.x.x', userAgent: 'Chrome' },
  ];
  const updates: unknown[] = [];
  const db = {
    session: {
      findUnique: async ({ where, include }: { where: { id: string }; include?: unknown }) => {
        const r = rows.find((x) => x.id === where.id);
        return r ? { ...r, ...(include ? { user } : {}) } : null;
      },
      findMany: async ({ where }: { where: { userId: string } }) => rows.filter((r) => r.userId === where.userId),
      update: async (a: unknown) => { updates.push(a); return a; },
      deleteMany: async ({ where }: { where: { userId: string; id?: { not: string } } }) => {
        const gone = rows.filter((r) => r.userId === where.userId && (!where.id || r.id !== where.id.not));
        for (const g of gone) rows.splice(rows.indexOf(g), 1);
        return { count: gone.length };
      },
    },
  } as unknown as Db;
  return { db, rows, updates };
}

async function server(db: Db) {
  const app = Fastify();
  registerApi(app, { db, csrfSecret: SECRET });
  await app.ready();
  return app;
}
const headers = { cookie: `${COOKIE}=${mine}`, 'x-csrf-token': csrfToken(SECRET, mine) };

describe('Account sessions (#321)', () => {
  it('lists sessions with created, last seen and the current marker', async () => {
    const app = await server(fakeDb().db);
    const r = (await app.inject({ url: '/auth/sessions', headers })).json() as { id: string; current: boolean; lastSeenAt: string; createdAt: string }[];
    expect(r.map((s) => s.current)).toEqual([true, false]);
    expect(r[0]!.lastSeenAt).toBeTypeOf('string');
    expect(r[0]!.createdAt).toBeTypeOf('string');
  });

  it('logout-all with keepCurrent ends only the other sessions and keeps the cookie', async () => {
    const { db, rows } = fakeDb();
    const app = await server(db);
    const r = await app.inject({ method: 'POST', url: '/auth/logout-all', headers: { ...headers, 'content-type': 'application/json' }, payload: { keepCurrent: true } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, signedOut: 1 });
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(rows.map((x) => x.id)).toEqual([hash(mine)]);
  });

  it('logout-all without a body still ends every session and clears the cookie', async () => {
    const { db, rows } = fakeDb();
    const app = await server(db);
    const r = await app.inject({ method: 'POST', url: '/auth/logout-all', headers });
    expect(r.statusCode).toBe(200);
    expect(String(r.headers['set-cookie'])).toContain(`${COOKIE}=;`);
    expect(rows).toEqual([]);
  });

  it('logout-all keepCurrent still requires the CSRF token', async () => {
    const { db, rows } = fakeDb();
    const app = await server(db);
    const r = await app.inject({ method: 'POST', url: '/auth/logout-all', headers: { cookie: headers.cookie, 'content-type': 'application/json' }, payload: { keepCurrent: true } });
    expect(r.statusCode).toBe(403);
    expect(rows).toHaveLength(2);
  });

  it('refreshes lastSeenAt at most once per interval', async () => {
    const now = new Date('2026-12-18T12:00:00Z');
    const { db, rows, updates } = fakeDb(now);
    rows[0]!.lastSeenAt = new Date(now.getTime() - SESSION_SEEN_INTERVAL_MS + 1000);
    expect(await renewSessionIfNeeded(db, mine, now)).toBeNull();
    expect(updates).toHaveLength(0);
    rows[0]!.lastSeenAt = new Date(now.getTime() - SESSION_SEEN_INTERVAL_MS);
    expect(await renewSessionIfNeeded(db, mine, now)).toBeNull();
    expect(updates).toEqual([{ where: { id: hash(mine) }, data: { lastSeenAt: now } }]);
  });
});
