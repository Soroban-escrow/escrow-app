import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { openApiDocument } from '../src/routes/openapi.js';
import { buildServer } from '../src/server.js';
import { createDb } from '../src/db.js';

const cfg = loadConfig({
  DATABASE_URL: 'postgresql://unused',
  BOUNTY_CONTRACT_ID: 'CCEKBPYCWKNTXIQLXJHVAF7RYGUZZ6MITA7VVJBOK5BHXUO44ELZ4F4V',
  SESSION_SECRET: 's'.repeat(32),
  CSRF_SECRET: 'c'.repeat(32),
  GITHUB_WEBHOOK_SECRET: 'hooksecret',
  LOG_LEVEL: 'silent',
});

describe('openapi', () => {
  it('serves an OpenAPI 3.1 document generated from the route schemas', async () => {
    const app = await buildServer(cfg, { insert: async () => true, remove: async () => {}, enqueue: async () => {} });
    const r = await app.inject('/openapi.json');
    expect(r.statusCode).toBe(200);
    const doc = r.json() as typeof openApiDocument;
    expect(doc).toEqual(openApiDocument);
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.paths['/bounties']).toBeDefined();
    expect(doc.paths['/wallet/challenge']).toBeDefined();
    expect(doc.paths['/admin/status']).toBeDefined();

    type BodyOperation = { requestBody?: { content: { 'application/json': { schema: { properties?: Record<string, unknown> } } } } };
    const challenge = doc.paths['/wallet/challenge']?.post as BodyOperation | undefined;
    expect(challenge?.requestBody?.content['application/json'].schema.properties?.address).toEqual({ type: 'string' });
  });

  it('bounty detail response excludes internal payout fields (#290)', async () => {
    const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgresql://skillescrow:skillescrow@localhost:5432/skillescrow_test');
    try {
      const repo = await db.repo.create({ data: { fullName: 'test/repo', private: false } });
      const bounty = await db.bounty.create({
        data: {
          repoId: repo.id,
          issueNumber: 1,
          issueTitle: 'Test',
          amount: 100_000_000n,
          token: 'USDC',
          feeBps: 300,
          status: 'OPEN',
          maintainerGithubId: 1n,
        },
      });
      await db.payout.create({
        data: {
          bountyId: bounty.id,
          prNumber: 1,
          winnerGithubId: 2n,
          status: 'PENDING',
          idempotencyKey: 'test-key',
        },
      });

      const app = await buildServer(cfg, { insert: async () => true, remove: async () => {}, enqueue: async () => {} }, db);
      const r = await app.inject(`/bounties/${bounty.id}`);
      expect(r.statusCode).toBe(200);
      const body = r.json() as Record<string, unknown>;
      const payouts = body.payouts as Array<Record<string, unknown>>;
      expect(payouts).toHaveLength(1);

      const payout = payouts[0]!;
      expect(payout).toHaveProperty('status');
      expect(payout).toHaveProperty('prNumber');
      expect(payout).toHaveProperty('createdAt');
      expect(payout).toHaveProperty('updatedAt');
      expect(payout).not.toHaveProperty('idempotencyKey');
      expect(payout).not.toHaveProperty('lastError');
      expect(payout).not.toHaveProperty('attempts');
      expect(payout).not.toHaveProperty('nextAttemptAt');
      expect(payout).not.toHaveProperty('winnerGithubId');
    } finally {
      await db.$disconnect();
    }
  });
});
