import { DisputeStatus } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db.js';
import { ALERT_WEBHOOK_FORMATS, alertPayload, alertSender, collectAlerts, memoryCooldown, redisCooldown } from '../src/ops/alerts.js';
import { loadConfig } from '../src/config.js';

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgresql://skillescrow:skillescrow@localhost:5432/skillescrow_test');
afterAll(() => db.$disconnect());
const NOW = new Date('2026-11-02T12:00:00Z');

beforeEach(async () => {
  await db.$executeRawUnsafe('TRUNCATE "Payout","Dispute","Bounty","Repo","Installation","IndexerCursor" CASCADE');
  await db.installation.create({ data: { id: 1n, accountLogin: 'o', accountType: 'User' } });
  await db.repo.create({ data: { id: 100n, installationId: 1n, fullName: 'o/r', private: false } });
});
const bounty = (id: bigint, deadline: Date) => db.bounty.create({ data: { id, repoId: 100n, issueNumber: Number(id), issueTitle: '', issueUrl: '', criteria: [], maintainer: 'GM', token: 'C', amount: '1', feeBps: 300, deadline, relayerAllowed: true, status: 'OPEN', fundTx: 't', createdAt: NOW } });

describe('collectAlerts', () => {
  it('is quiet when healthy', async () => {
    expect(await collectAlerts({ db, now: () => NOW, minRelayerXlm: 50, relayerBalanceXlm: 500 })).toEqual([]);
  });
  it('flags low relayer balance, failed payouts, indexer lag and old disputes', async () => {
    await bounty(1n, new Date(NOW.getTime() + 30 * 864e5));
    await db.payout.create({ data: { bountyId: 1n, prNumber: 1, winnerGithubId: 9n, status: 'FAILED', idempotencyKey: 'release:1' } });
    await db.indexerCursor.create({ data: { id: 'bounty_escrow', ledger: 1000 } });
    await db.dispute.create({ data: { bountyId: 1n, openedByGithubId: 9n, reason: 'x', evidence: {}, status: DisputeStatus.REQUESTED, createdAt: new Date(NOW.getTime() - 40 * 3600e3) } });
    const a = await collectAlerts({ db, now: () => NOW, minRelayerXlm: 50, relayerBalanceXlm: 3, latestLedger: 1200 });
    expect(a.join('|')).toMatch(/Relayer balance low/);
    expect(a.join('|')).toMatch(/1 payout\(s\) FAILED/);
    expect(a.join('|')).toMatch(/200 ledgers behind/);
    expect(a.join('|')).toMatch(/older than 36 h/);
  });
  it('flags a merged-but-unpaid PR when the refund window is near, but not when far away', async () => {
    await bounty(1n, new Date(NOW.getTime() + 24 * 3600e3));
    await bounty(2n, new Date(NOW.getTime() + 20 * 864e5));
    for (const id of [1n, 2n]) await db.payout.create({ data: { bountyId: id, prNumber: 1, winnerGithubId: 9n, status: 'PENDING_WALLET', idempotencyKey: `release:${id}` } });
    const a = await collectAlerts({ db, now: () => NOW, minRelayerXlm: 50 });
    expect(a).toHaveLength(1);
    expect(a[0]).toContain('Bounty 1');
  });
});

describe('alertSender', () => {
  it('posts once per message per cooldown', async () => {
    const posts: string[] = [];
    const f = (async (_u: string, init: { body: string }) => (posts.push(init.body), new Response())) as unknown as typeof fetch;
    const send = alertSender('https://hook.test', () => {}, 1000, f);
    await send(['a', 'b'], 0); await send(['a'], 500); await send(['a'], 1500);
    expect(posts).toHaveLength(3);
  });
});

describe('alertSender cooldown persistence', () => {
  it('does not resend after a restart inside the cooldown; resends once it expires', async () => {
    const posts: string[] = [];
    const f = (async (_u: string, init: { body: string }) => (posts.push(init.body), new Response())) as unknown as typeof fetch;
    // Fake Redis with a controllable clock and TTL semantics (SET key value EX ttl NX).
    let clock = 1_000_000;
    const data = new Map<string, { expiresAt: number }>();
    const redis = {
      set: async (key: string, _value: string, mode: 'EX', ttl: number, nx: 'NX') => {
        if (mode !== 'EX' || nx !== 'NX') throw new Error('unexpected SET');
        const current = data.get(key);
        if (current && current.expiresAt > clock) return null;
        data.set(key, { expiresAt: clock + ttl * 1000 });
        return 'OK';
      },
    };
    // Each call builds a fresh sender: the only shared state is the Redis store.
    const make = () => alertSender('https://hook.test', () => {}, 1000, f, redisCooldown(redis));

    await make()(['disk full'], clock);
    await make()(['disk full'], clock + 500); // simulated restart mid-cooldown
    expect(posts).toHaveLength(1);

    clock += 1001;
    await make()(['disk full'], clock); // TTL elapsed
    expect(posts).toHaveLength(2);
  });
});

describe('config', () => {
  const base = { DATABASE_URL: 'x', BOUNTY_CONTRACT_ID: 'CCEKBPYCWKNTXIQLXJHVAF7RYGUZZ6MITA7VVJBOK5BHXUO44ELZ4F4V', SESSION_SECRET: 's'.repeat(32), CSRF_SECRET: 'c'.repeat(32), GITHUB_WEBHOOK_SECRET: 'hooksecret' };
  it('refuses an env-held relayer secret on mainnet', () => {
    const secret = 'S' + 'A'.repeat(55);
    expect(loadConfig({ ...base, RELAYER_SECRET: secret }).RELAYER_SECRET).toBe(secret);
    expect(() => loadConfig({ ...base, STELLAR_NETWORK: 'mainnet', RELAYER_SECRET: secret })).toThrow(/mainnet/);
    expect(() => loadConfig({ ...base, RELAYER_SECRET: 'nope' })).toThrow();
  });
});

describe('GitHub App config', () => {
  const base = { DATABASE_URL: 'x', BOUNTY_CONTRACT_ID: 'CCEKBPYCWKNTXIQLXJHVAF7RYGUZZ6MITA7VVJBOK5BHXUO44ELZ4F4V', SESSION_SECRET: 's'.repeat(32), CSRF_SECRET: 'c'.repeat(32), GITHUB_WEBHOOK_SECRET: 'hooksecret' };
  const app = { GITHUB_APP_ID: '123', GITHUB_APP_SLUG: 'x', GITHUB_APP_PRIVATE_KEY: '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----', GITHUB_CLIENT_ID: 'Iv1.x', GITHUB_CLIENT_SECRET: 'sec' };
  it('is all-or-none and checks the shapes', () => {
    expect(loadConfig({ ...base, ...app }).GITHUB_APP_ID).toBe('123');
    expect(loadConfig(base).GITHUB_APP_ID).toBeUndefined();
    expect(() => loadConfig({ ...base, GITHUB_APP_ID: '123' })).toThrow(/all five/);
    expect(() => loadConfig({ ...base, ...app, GITHUB_APP_ID: 'abc' })).toThrow();
    expect(() => loadConfig({ ...base, ...app, GITHUB_APP_PRIVATE_KEY: 'not a key' })).toThrow();
  });
});

describe('alert webhook formats (#90)', () => {
  const capture = () => {
    const bodies: unknown[] = [];
    const f = (async (_u: string, init: { body: string }) => (bodies.push(JSON.parse(init.body)), new Response())) as unknown as typeof fetch;
    return { bodies, f };
  };

  it('posts { text } for slack', async () => {
    const { bodies, f } = capture();
    await alertSender('https://hooks.slack.test/x', () => {}, 1000, f, memoryCooldown(), 'slack')(['disk full'], 1);
    expect(bodies).toEqual([{ text: 'SkillEscrow: disk full' }]);
  });

  it('posts { content } for discord, with mentions disabled', async () => {
    const { bodies, f } = capture();
    await alertSender('https://discord.test/api/webhooks/1/x', () => {}, 1000, f, memoryCooldown(), 'discord')(['@everyone payout failed'], 1);
    expect(bodies).toEqual([{ content: 'SkillEscrow: @everyone payout failed', username: 'SkillEscrow', allowed_mentions: { parse: [] } }]);
    expect(bodies[0]).not.toHaveProperty('text');
  });

  it('truncates discord content to the 2000 character limit', () => {
    const p = alertPayload('discord', 'x'.repeat(5000)) as { content: string };
    expect(p.content).toHaveLength(2000);
    expect(p.content.endsWith('…')).toBe(true);
  });

  it('generic keeps the original text field and adds the raw message', async () => {
    const { bodies, f } = capture();
    await alertSender('https://hook.test', () => {}, 1000, f, memoryCooldown(), 'generic')(['disk full'], 1);
    expect(bodies).toEqual([{ text: 'SkillEscrow: disk full', message: 'disk full', source: 'skillescrow' }]);
  });

  it('defaults to generic when no format is given', async () => {
    const { bodies, f } = capture();
    await alertSender('https://hook.test', () => {}, 1000, f)(['disk full'], 1);
    expect(bodies[0]).toMatchObject({ text: 'SkillEscrow: disk full' });
  });

  it('every format has a payload', () => {
    for (const format of ALERT_WEBHOOK_FORMATS) expect(Object.keys(alertPayload(format, 'm')).length).toBeGreaterThan(0);
  });

  it('ALERT_WEBHOOK_FORMAT is validated and defaults to generic', () => {
    const base = { DATABASE_URL: 'x', BOUNTY_CONTRACT_ID: 'CCEKBPYCWKNTXIQLXJHVAF7RYGUZZ6MITA7VVJBOK5BHXUO44ELZ4F4V', SESSION_SECRET: 's'.repeat(32), CSRF_SECRET: 'c'.repeat(32), GITHUB_WEBHOOK_SECRET: 'hooksecret' };
    expect(loadConfig(base).ALERT_WEBHOOK_FORMAT).toBe('generic');
    expect(loadConfig({ ...base, ALERT_WEBHOOK_FORMAT: 'discord' }).ALERT_WEBHOOK_FORMAT).toBe('discord');
    expect(loadConfig({ ...base, ALERT_WEBHOOK_FORMAT: 'slack' }).ALERT_WEBHOOK_FORMAT).toBe('slack');
    expect(() => loadConfig({ ...base, ALERT_WEBHOOK_FORMAT: 'teams' })).toThrow();
  });
});
