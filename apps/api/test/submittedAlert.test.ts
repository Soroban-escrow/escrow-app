import { describe, expect, it } from 'vitest';
import { collectAlerts } from '../src/ops/alerts.js';

const NOW = new Date('2026-01-01T12:00:00Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

/** Only the payout queries matter here; the other alert sources return empty results. */
function fakeDb(submitted: { bountyId: bigint; txHash: string | null; updatedAt: Date }[]) {
  return {
    payout: {
      count: async () => 0,
      findMany: async ({ where }: { where: { status: unknown; updatedAt?: { lt: Date } } }) => {
        if (where.status === 'SUBMITTED') {
          return submitted.filter((p) => p.updatedAt < where.updatedAt!.lt);
        }
        return [];
      },
    },
    indexerCursor: { findUnique: async () => null },
    dispute: { count: async () => 0 },
  } as never;
}

describe('stuck SUBMITTED payout alert (#87)', () => {
  it('alerts for a payout SUBMITTED longer than 10 minutes, with bounty id and tx hash', async () => {
    const msgs = await collectAlerts({
      db: fakeDb([{ bountyId: 42n, txHash: 'abc123', updatedAt: minutesAgo(11) }]),
      now: () => NOW,
      minRelayerXlm: 0,
    });
    const stuck = msgs.filter((m) => m.includes('SUBMITTED'));
    expect(stuck).toHaveLength(1);
    expect(stuck[0]).toContain('bounty 42');
    expect(stuck[0]).toContain('tx abc123');
    expect(stuck[0]).toContain('10 min');
  });

  it('does not alert for a payout submitted 9 minutes ago', async () => {
    const msgs = await collectAlerts({
      db: fakeDb([{ bountyId: 42n, txHash: 'abc123', updatedAt: minutesAgo(9) }]),
      now: () => NOW,
      minRelayerXlm: 0,
    });
    expect(msgs.some((m) => m.includes('SUBMITTED'))).toBe(false);
  });

  it('honours a configured threshold', async () => {
    const msgs = await collectAlerts({
      db: fakeDb([{ bountyId: 42n, txHash: null, updatedAt: minutesAgo(9) }]),
      now: () => NOW,
      minRelayerXlm: 0,
      submittedStaleMinutes: 5,
    });
    const stuck = msgs.filter((m) => m.includes('SUBMITTED'));
    expect(stuck).toHaveLength(1);
    expect(stuck[0]).toContain('tx unknown');
  });
});
