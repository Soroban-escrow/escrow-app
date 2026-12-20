import { describe, expect, it, vi } from 'vitest';
import { alertSender, collectAlerts, indexerLagMonitor } from './alerts.js';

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
