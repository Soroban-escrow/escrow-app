import Fastify, { type FastifyRequest } from 'fastify';
import type { Job } from 'bullmq';
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { registerAdmin } from '../src/routes/admin.js';
import type { Authed } from '../src/routes/http.js';
import { deadLetters, type FailedJobSource, type WebhookDeadLetters, type WebhookJob } from '../src/worker/queue.js';

/** A fake BullMQ job: just the fields and methods the dead-letter list touches. */
function job(id: string, state: string, failedReason = 'boom') {
  const retries: unknown[] = [];
  const j = {
    id, name: 'issues', data: { id, deliveryId: id, event: 'issues', payload: {} },
    failedReason, attemptsMade: 5, finishedOn: Date.parse('2026-12-01T00:00:00Z'),
    getState: async () => state,
    retry: async (...args: unknown[]) => { retries.push(args); state = 'waiting'; },
  };
  return { job: j as unknown as Job<WebhookJob>, retries };
}

function source(jobs: ReturnType<typeof job>[]): FailedJobSource & { ranges: [number?, number?][] } {
  const ranges: [number?, number?][] = [];
  return {
    ranges,
    getFailed: async (start, end) => { ranges.push([start, end]); return jobs.map((j) => j.job); },
    getJob: async (id) => jobs.find((j) => j.job.id === id)?.job,
  };
}

describe('deadLetters (#317)', () => {
  it('lists failed jobs with event, delivery id and error', async () => {
    const src = source([job('d-1', 'failed', 'GitHub 502')]);
    expect(await deadLetters(src).listFailed(10)).toEqual([
      { id: 'd-1', deliveryId: 'd-1', event: 'issues', error: 'GitHub 502', attemptsMade: 5, failedAt: '2026-12-01T00:00:00.000Z' },
    ]);
    expect(src.ranges).toEqual([[0, 9]]);
  });

  it('retries a failed job by id with a fresh attempt budget', async () => {
    const failed = job('d-1', 'failed');
    const dl = deadLetters(source([failed, job('d-2', 'completed')]));
    expect(await dl.retry('d-1')).toBe('retried');
    expect(failed.retries).toEqual([['failed', { resetAttemptsMade: true, resetAttemptsStarted: true }]]);
    expect(await dl.retry('d-2')).toBe('not_failed');
    expect(await dl.retry('missing')).toBe('not_found');
  });
});

async function server(webhooks?: WebhookDeadLetters, admin = true) {
  const audits: unknown[] = [];
  const app = Fastify();
  const authed = () => ({
    preHandler: async (req: FastifyRequest) => { (req as Authed).user = { githubId: admin ? 1n : 2n } as Authed['user']; },
  });
  const db = { auditLog: { create: async (a: unknown) => { audits.push(a); return a; } } } as unknown as Db;
  registerAdmin(app, { db, chain: {} as never, adminGithubIds: [1n], webhooks }, authed);
  await app.ready();
  return { app, audits };
}

describe('admin webhook dead-letter routes (#317)', () => {
  const fakeList = (): WebhookDeadLetters & { retried: string[] } => {
    const retried: string[] = [];
    return {
      retried,
      listFailed: async () => [{ id: 'd-1', deliveryId: 'd-1', event: 'issues', error: 'boom', attemptsMade: 5, failedAt: null }],
      retry: async (id) => (id === 'd-1' ? (retried.push(id), 'retried') : id === 'd-2' ? 'not_failed' : 'not_found'),
    };
  };

  it('GET /admin/webhooks/failed returns event, delivery id and error', async () => {
    const { app } = await server(fakeList());
    const r = await app.inject({ url: '/admin/webhooks/failed' });
    expect(r.statusCode).toBe(200);
    expect(r.json()[0]).toMatchObject({ event: 'issues', deliveryId: 'd-1', error: 'boom' });
    expect((await app.inject({ url: '/admin/webhooks/failed?limit=0' })).statusCode).toBe(400);
  });

  it('POST /admin/webhooks/failed/:id/retry re-enqueues and audits', async () => {
    const list = fakeList();
    const { app, audits } = await server(list);
    const r = await app.inject({ method: 'POST', url: '/admin/webhooks/failed/d-1/retry' });
    expect(r.statusCode).toBe(200);
    expect(list.retried).toEqual(['d-1']);
    expect(audits).toHaveLength(1);
    expect((await app.inject({ method: 'POST', url: '/admin/webhooks/failed/d-2/retry' })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/admin/webhooks/failed/nope/retry' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/admin/webhooks/failed/bad%20id/retry' })).statusCode).toBe(404);
    expect(list.retried).toEqual(['d-1']);
  });

  it('is admin only and 503 without a queue', async () => {
    expect((await (await server(fakeList(), false)).app.inject({ url: '/admin/webhooks/failed' })).statusCode).toBe(403);
    expect((await (await server(undefined)).app.inject({ url: '/admin/webhooks/failed' })).statusCode).toBe(503);
  });
});
