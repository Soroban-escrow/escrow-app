import { describe, expect, it, vi } from 'vitest';
import { alertSender, collectAlerts, indexerLagMonitor } from './alerts.js';
import { webhookQueueCounts } from '../worker/queue.js';

describe('collectAlerts (#156)', () => {
  it('includes runbook links for every alert condition', async () => {
    const now = new Date('2026-11-19T12:00:00Z');
    const db = {
      payout: {
        count: vi.fn(async () => 2),
        // each payout query gets its own rows
        findMany: vi.fn(async ({ where }: { where: { status: unknown; lastError?: unknown } }) => {
          if (where.status === 'SUBMITTED') return [{ bountyId: 7n, txHash: 'abc' }];
          if (where.status === 'FAILED' && where.lastError) return [{ bountyId: 9n, lastError: 'gave up after 12 attempts: rpc' }];
          return [{ status: 'PENDING_WALLET', bounty: { id: 42n, deadline: now } }];
        }),
      },
      indexerCursor: {
        findUnique: vi.fn(async () => ({ id: 'bounty_escrow', ledger: 1000 })),
      },
      dispute: {
        count: vi.fn(async () => 1),
      },
    };

    const alerts = await collectAlerts({
      db: db as never,
      now: () => now,
      relayerBalanceXlm: 12.5,
      minRelayerXlm: 50,
      latestLedger: 1100,
    });

    expect(alerts).toHaveLength(7);
    expect(alerts[0]).toContain('#alert-relayer-balance-low');
    expect(alerts[1]).toContain('#alert-payouts-failed');
    expect(alerts[2]).toContain('#alert-payout-gave-up');
    expect(alerts[3]).toContain('#alert-indexer-lag');
    expect(alerts[4]).toContain('#alert-disputes-overdue');
    expect(alerts[5]).toContain('#alert-payouts-stuck-submitted');
    expect(alerts[6]).toContain('#alert-refund-window-near');
  });
});

describe('indexer lag alert rule', () => {
  it('deduplicates lag alerts as the measured lag changes', async () => {
    const sent: string[] = [];
    const send = alertSender(undefined, (_message, extra) => sent.push(String(extra)), 60_000);
    await send(['Indexer is 80 ledgers behind — see docs/RUNBOOK.md#alert-indexer-lag'], 0);
    await send(['Indexer is 81 ledgers behind — see docs/RUNBOOK.md#alert-indexer-lag'], 1000);
    expect(sent).toHaveLength(1);
  });
  it('requires sustained lag and resets after recovery', () => {
    const monitor = indexerLagMonitor(5);
    const at = (minute: number) => new Date(2026, 0, 1, 0, minute);
    expect(monitor(61, at(0))).toBe(false);
    expect(monitor(61, at(4))).toBe(false);
    expect(monitor(61, at(5))).toBe(true);
    expect(monitor(0, at(6))).toBe(false);
    expect(monitor(61, at(7))).toBe(false);
    expect(monitor(61, at(12))).toBe(true);
  });

  it('uses the configured threshold and monitor in alert collection', async () => {
    const monitor = indexerLagMonitor(5);
    const db = {
      payout: { count: async () => 0, findMany: async () => [] },
      indexerCursor: { findUnique: async () => ({ ledger: 100 }) },
      dispute: { count: async () => 0 },
    };
    const check = (minute: number, tip: number) => collectAlerts({
      db: db as never,
      now: () => new Date(2026, 0, 1, 0, minute),
      minRelayerXlm: 50,
      latestLedger: tip,
      indexerLagAlertLedgers: 75,
      lagMonitor: monitor,
    });
    expect(await check(0, 170)).toEqual([]);
    expect(await check(1, 180)).toEqual([]);
    expect(await check(5, 180)).toEqual([]);
    expect((await check(6, 180))[0]).toContain('80 ledgers behind');
    expect(await check(7, 100)).toEqual([]);
  });
});

describe('webhook queue alerts (#89)', () => {
  const quietDb = {
    payout: { count: async () => 0, findMany: async () => [] },
    indexerCursor: { findUnique: async () => null },
    dispute: { count: async () => 0 },
  };
  /** A fake BullMQ queue: only getJobCounts, which is all the alert pass reads. */
  const fakeQueue = (counts: Partial<Record<string, number>>) => {
    const getJobCounts = vi.fn(async (..._types: string[]) => counts);
    return { getJobCounts };
  };
  const check = async (counts: Partial<Record<string, number>>, thresholds: { webhookFailedAlert?: number; webhookWaitingAlert?: number } = {}) => {
    const queue = fakeQueue(counts);
    const alerts = await collectAlerts({ db: quietDb as never, minRelayerXlm: 0, webhookQueue: () => webhookQueueCounts(queue), ...thresholds });
    return { alerts, queue };
  };

  it('reads the failed and waiting counts from the queue', async () => {
    const { queue } = await check({ failed: 0, waiting: 0 });
    expect(queue.getJobCounts).toHaveBeenCalledWith('failed', 'waiting');
  });

  it('stays quiet at or below the thresholds', async () => {
    expect((await check({ failed: 0, waiting: 500 })).alerts).toEqual([]);
    expect((await check({ failed: 3, waiting: 10 }, { webhookFailedAlert: 3, webhookWaitingAlert: 10 })).alerts).toEqual([]);
    expect((await check({})).alerts).toEqual([]);
  });

  it('alerts on failed jobs above the threshold', async () => {
    const { alerts } = await check({ failed: 4, waiting: 0 }, { webhookFailedAlert: 3 });
    expect(alerts).toEqual(['Webhook queue has 4 failed job(s) (alert above 3) — see docs/RUNBOOK.md#alert-webhook-jobs-failed']);
  });

  it('alerts on a waiting backlog above the threshold', async () => {
    const { alerts } = await check({ failed: 0, waiting: 501 });
    expect(alerts).toEqual(['Webhook queue has 501 job(s) waiting (alert above 500) — see docs/RUNBOOK.md#alert-webhook-backlog']);
  });

  it('raises both alerts together', async () => {
    const { alerts } = await check({ failed: 2, waiting: 20 }, { webhookFailedAlert: 1, webhookWaitingAlert: 5 });
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toContain('#alert-webhook-jobs-failed');
    expect(alerts[1]).toContain('#alert-webhook-backlog');
  });

  it('skips the queue check when no queue is configured', async () => {
    expect(await collectAlerts({ db: quietDb as never, minRelayerXlm: 0 })).toEqual([]);
  });

  it('keeps one cooldown per queue alert as the counts change', async () => {
    const sent: string[] = [];
    const send = alertSender(undefined, (_message, extra) => sent.push(String(extra)), 60_000);
    await send(['Webhook queue has 4 failed job(s) (alert above 0) — see docs/RUNBOOK.md#alert-webhook-jobs-failed', 'Webhook queue has 600 job(s) waiting (alert above 500) — see docs/RUNBOOK.md#alert-webhook-backlog'], 0);
    await send(['Webhook queue has 5 failed job(s) (alert above 0) — see docs/RUNBOOK.md#alert-webhook-jobs-failed', 'Webhook queue has 650 job(s) waiting (alert above 500) — see docs/RUNBOOK.md#alert-webhook-backlog'], 1000);
    expect(sent).toHaveLength(2);
    await send(['Webhook queue has 6 failed job(s) (alert above 0) — see docs/RUNBOOK.md#alert-webhook-jobs-failed'], 61_000);
    expect(sent).toHaveLength(3);
  });
});
