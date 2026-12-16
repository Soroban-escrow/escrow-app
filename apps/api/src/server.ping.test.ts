import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config.js';
import { buildServer, type DeliveryStore } from './server.js';

const SECRET = 'test-webhook-secret';

function testConfig() {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://localhost:5432/test',
    BOUNTY_CONTRACT_ID: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    SESSION_SECRET: 's'.repeat(32),
    CSRF_SECRET: 'c'.repeat(32),
    GITHUB_WEBHOOK_SECRET: SECRET,
  });
}

function sign(body: string): string {
  return `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
}

describe('GitHub webhook ping event (#319)', () => {
  it('acknowledges ping with 200 without storing or enqueueing a job', async () => {
    const store: DeliveryStore = {
      insert: vi.fn().mockResolvedValue(true),
      remove: vi.fn().mockResolvedValue(undefined),
      enqueue: vi.fn().mockResolvedValue(undefined),
    };
    const app = await buildServer(testConfig(), store);
    const body = JSON.stringify({ zen: 'Responsive is better than fast.', hook_id: 1 });

    const res = await app.inject({
      method: 'POST',
      url: '/github/webhooks',
      headers: {
        'content-type': 'application/json',
        'x-github-delivery': 'delivery-ping-1',
        'x-github-event': 'ping',
        'x-hub-signature-256': sign(body),
      },
      payload: body,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, pong: true });
    expect(store.insert).not.toHaveBeenCalled();
    expect(store.enqueue).not.toHaveBeenCalled();

    await app.close();
  });

  it('still rejects unsigned ping deliveries with 401', async () => {
    const store: DeliveryStore = {
      insert: vi.fn().mockResolvedValue(true),
      remove: vi.fn().mockResolvedValue(undefined),
      enqueue: vi.fn().mockResolvedValue(undefined),
    };
    const app = await buildServer(testConfig(), store);
    const body = JSON.stringify({ zen: 'Keep it logically awesome.' });

    const res = await app.inject({
      method: 'POST',
      url: '/github/webhooks',
      headers: {
        'content-type': 'application/json',
        'x-github-delivery': 'delivery-ping-bad',
        'x-github-event': 'ping',
        'x-hub-signature-256': 'sha256=deadbeef',
      },
      payload: body,
    });

    expect(res.statusCode).toBe(401);
    expect(store.insert).not.toHaveBeenCalled();
    expect(store.enqueue).not.toHaveBeenCalled();

    await app.close();
  });
});
