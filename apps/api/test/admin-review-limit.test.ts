import Fastify, { type FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { DISPUTE_REVIEW_HOURS } from '../src/disputes.js';
import { registerAdmin } from '../src/routes/admin.js';
import type { Authed } from '../src/routes/http.js';

const HOUR_MS = 3600e3;
const NOW = new Date('2026-12-01T00:00:00Z');

/** Just enough of the Prisma client for the two read routes; no database needed. */
function fakeDb(disputeAgesHours: number[]): Db {
  const rows = disputeAgesHours.map((h, i) => ({
    id: `d${i}`, status: 'REQUESTED', reason: 'r', createdAt: new Date(NOW.getTime() - h * HOUR_MS),
    bounty: { id: 1n, prs: [], payouts: [], repo: { fullName: 'o/r' } },
  }));
  return {
    dispute: { findMany: async () => rows, count: async () => rows.length },
    payout: { count: async () => 0 },
    indexerCursor: { findUnique: async () => null },
  } as unknown as Db;
}

async function server(disputeAgesHours: number[], disputeReviewHours?: number) {
  const app = Fastify();
  const authed = () => ({
    preHandler: async (req: FastifyRequest) => { (req as Authed).user = { githubId: 1n } as Authed['user']; },
  });
  registerAdmin(app, {
    db: fakeDb(disputeAgesHours), chain: {} as never, now: () => NOW, adminGithubIds: [1n], disputeReviewHours,
  }, authed);
  await app.ready();
  return app;
}

describe('dispute review limit (#360)', () => {
  it('reports the default limit in /admin/status', async () => {
    const app = await server([]);
    expect((await app.inject({ url: '/admin/status' })).json().disputeReviewHours).toBe(DISPUTE_REVIEW_HOURS);
  });

  it('uses a configured limit for both the overdue flag and /admin/status', async () => {
    const app = await server([11, 13], 12);
    expect((await app.inject({ url: '/admin/status' })).json().disputeReviewHours).toBe(12);
    const disputes = (await app.inject({ url: '/admin/disputes' })).json() as { overdue: boolean }[];
    expect(disputes.map((d) => d.overdue)).toEqual([false, true]);
  });
});
