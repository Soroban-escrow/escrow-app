import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { WEBHOOK_BODY_LIMIT } from '../src/github/signature.js';
import { buildServer, type DeliveryStore } from '../src/server.js';

const env = {
  DATABASE_URL: 'postgresql://x',
  BOUNTY_CONTRACT_ID: 'CCEKBPYCWKNTXIQLXJHVAF7RYGUZZ6MITA7VVJBOK5BHXUO44ELZ4F4V',
  SESSION_SECRET: 's'.repeat(32),
  CSRF_SECRET: 'c'.repeat(32),
  GITHUB_WEBHOOK_SECRET: 'hooksecret',
  LOG_LEVEL: 'silent',
};
const sign = (body: string) => 'sha256=' + createHmac('sha256', 'hooksecret').update(body).digest('hex');

function fake() {
  const seen = new Set<string>();
  const queued: string[] = [];
  const control = { failEnqueue: false };
  const inserted: string[] = [];
  const store: DeliveryStore = {
    insert: async (id) => (inserted.push(id), seen.has(id) ? false : (seen.add(id), true)),
    remove: async (id) => void seen.delete(id),
    enqueue: async (id) => {
      if (control.failEnqueue) throw new Error('redis: connection refused');
      queued.push(id);
    },
  };
  return { store, queued, control, inserted };
}

const post = (app: Awaited<ReturnType<typeof buildServer>>, body: string, headers: Record<string, string>) =>
  app.inject({ method: 'POST', url: '/github/webhooks', payload: body, headers: { 'content-type': 'application/json', ...headers } });

describe('config', () => {
  it('fails fast on missing vars', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(loadConfig(env).PORT).toBe(3001);
  });
});

describe('webhook', () => {
  const body = JSON.stringify({ action: 'opened' });
  it('accepts a valid signature and queues', async () => {
    const { store, queued } = fake();
    const app = await buildServer(loadConfig(env), store);
    const r = await post(app, body, { 'x-hub-signature-256': sign(body), 'x-github-delivery': 'd1', 'x-github-event': 'issues' });
    expect(r.statusCode).toBe(202);
    expect(queued).toEqual(['d1']);
  });
  it('rejects invalid and missing signatures', async () => {
    const { store, queued } = fake();
    const app = await buildServer(loadConfig(env), store);
    const h = { 'x-github-delivery': 'd1', 'x-github-event': 'issues' };
    expect((await post(app, body, { ...h, 'x-hub-signature-256': sign('other') })).statusCode).toBe(401);
    expect((await post(app, body, h)).statusCode).toBe(401);
    expect((await post(app, body, { ...h, 'x-hub-signature-256': 'sha256=zz' })).statusCode).toBe(401);
    expect(queued).toEqual([]);
  });
  it('ignores duplicate deliveries', async () => {
    const { store, queued } = fake();
    const app = await buildServer(loadConfig(env), store);
    const h = { 'x-hub-signature-256': sign(body), 'x-github-delivery': 'd1', 'x-github-event': 'issues' };
    expect((await post(app, body, h)).statusCode).toBe(202);
    expect((await post(app, body, h)).statusCode).toBe(200);
    expect(queued).toEqual(['d1']);
  });
  it('a failed enqueue is a 5xx and its redelivery is processed exactly once (#164)', async () => {
    const { store, queued, control } = fake();
    const app = await buildServer(loadConfig(env), store);
    const h = { 'x-hub-signature-256': sign(body), 'x-github-delivery': 'd2', 'x-github-event': 'issues' };
    control.failEnqueue = true;
    expect((await post(app, body, h)).statusCode).toBe(503);
    expect(queued).toEqual([]);
    control.failEnqueue = false;
    expect((await post(app, body, h)).statusCode).toBe(202); // GitHub redelivers after the 5xx
    expect((await post(app, body, h)).statusCode).toBe(200); // any later redelivery is a duplicate
    expect(queued).toEqual(['d2']);
  });
  it('health', async () => {
    const app = await buildServer(loadConfig(env), fake().store);
    expect((await app.inject('/health')).statusCode).toBe(200);
  });
});

describe('webhook body limit and header precheck (#318)', () => {
  const h = { 'x-github-delivery': 'd9', 'x-github-event': 'issues' };
  it('rejects a request without a signature header before reading the body', async () => {
    const { store, queued } = fake();
    const app = await buildServer(loadConfig(env), store);
    // oversized and unsigned: a 401 (not a 413) shows the header was checked before the body was read
    const r = await post(app, 'a'.repeat(WEBHOOK_BODY_LIMIT + 1), h);
    expect(r.statusCode).toBe(401);
    expect(r.json().error.code).toBe('bad_signature');
    expect((await post(app, '{}', { ...h, 'x-hub-signature-256': 'sha1=abc' })).statusCode).toBe(401);
    expect((await post(app, '{}', { ...h, 'x-hub-signature-256': 'sha256=' })).statusCode).toBe(401);
    expect(queued).toEqual([]);
  });
  it('sets an explicit 25 MB limit and rejects a larger body with 413', async () => {
    expect(WEBHOOK_BODY_LIMIT).toBe(25 * 1024 * 1024);
    const { store, queued } = fake();
    const app = await buildServer(loadConfig(env), store);
    const big = '"' + 'a'.repeat(WEBHOOK_BODY_LIMIT) + '"';
    const r = await post(app, big, { ...h, 'x-hub-signature-256': sign(big) });
    expect(r.statusCode).toBe(413);
    expect(queued).toEqual([]);
  });
  it('accepts a signed body above Fastify\'s 1 MiB default', async () => {
    const { store, queued } = fake();
    const app = await buildServer(loadConfig(env), store);
    const body = JSON.stringify({ action: 'opened', pad: 'a'.repeat(2 * 1024 * 1024) });
    const r = await post(app, body, { ...h, 'x-hub-signature-256': sign(body) });
    expect(r.statusCode).toBe(202);
    expect(queued).toEqual(['d9']);
  });
});

describe('webhook ping (#319)', () => {
  const body = JSON.stringify({ zen: 'Keep it logically awesome.', hook_id: 1 });
  it('acknowledges a signed ping without storing or queueing it', async () => {
    const { store, queued, inserted } = fake();
    const app = await buildServer(loadConfig(env), store);
    const r = await post(app, body, { 'x-hub-signature-256': sign(body), 'x-github-delivery': 'p1', 'x-github-event': 'ping' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ pong: true });
    expect(inserted).toEqual([]);
    expect(queued).toEqual([]);
  });
  it('still requires a valid signature for a ping', async () => {
    const { store, queued } = fake();
    const app = await buildServer(loadConfig(env), store);
    const r = await post(app, body, { 'x-hub-signature-256': sign('other'), 'x-github-delivery': 'p1', 'x-github-event': 'ping' });
    expect(r.statusCode).toBe(401);
    expect(queued).toEqual([]);
  });
});
