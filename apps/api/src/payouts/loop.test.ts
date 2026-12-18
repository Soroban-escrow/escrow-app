import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { relayRelease } from './payout.js';
import { BACKOFF_CAP_MS, BACKOFF_JITTER, backoffMs, relayerPass } from './loop.js';

vi.mock('./payout.js', () => ({ relayRelease: vi.fn() }));

describe('backoffMs (#312)', () => {
  it('doubles from 2 s and never exceeds the cap', () => {
    expect(backoffMs(1, () => 0)).toBe(2000);
    expect(backoffMs(2, () => 0)).toBe(4000);
    expect(backoffMs(3, () => 0)).toBe(8000);
    expect(backoffMs(30, () => 0)).toBe(BACKOFF_CAP_MS);
  });

  it('shaves up to 20% off the scheduled delay, at random', () => {
    expect(backoffMs(2, () => 0.5)).toBe(3600); // 4000 * (1 - 0.2 * 0.5)
    const longest = backoffMs(2, () => 0);
    const shortest = backoffMs(2, () => 0.999999);
    expect(longest).toBe(4000);
    expect(shortest).toBeGreaterThanOrEqual(Math.round(4000 * (1 - BACKOFF_JITTER)));
    expect(shortest).toBeLessThanOrEqual(4000);
  });

  it('spreads payouts that failed together across the window', () => {
    const delays = [0, 0.25, 0.5, 0.75, 0.999].map((r) => backoffMs(4, () => r));
    expect(new Set(delays).size).toBe(delays.length);
  });

  it('keeps the cap with jitter applied', () => {
    for (const r of [0, 0.5, 0.999]) {
      const delay = backoffMs(40, () => r);
      expect(delay).toBeLessThanOrEqual(BACKOFF_CAP_MS);
      expect(delay).toBeGreaterThanOrEqual(Math.round(BACKOFF_CAP_MS * (1 - BACKOFF_JITTER)));
    }
  });
});

/** A payout row as the pass reads it, plus a recorder for the updates it writes. */
function fakeDb(rows: { id: string; bountyId: bigint; createdAt: Date; attempts: number }[]) {
  const updates: { where: { id: string }; data: { nextAttemptAt: Date | null } }[] = [];
  const db = {
    payout: {
      findMany: async () => rows,
      update: async (args: { where: { id: string }; data: { nextAttemptAt: Date | null } }) => {
        updates.push(args);
        return {};
      },
    },
  };
  return { db, updates };
}

const deps = (db: unknown) => ({ db, chain: {}, notifier: {}, webUrl: '' }) as never;
const relayer = {} as never;
const T0 = new Date('2026-12-01T00:00:00Z');

describe('relayerPass time limits (#311)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.mocked(relayRelease).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives a payout that outlives its deadline a backoff and moves on to the next', async () => {
    const { db, updates } = fakeDb([
      { id: 'slow', bountyId: 1n, createdAt: T0, attempts: 0 },
      { id: 'quick', bountyId: 2n, createdAt: T0, attempts: 0 },
    ]);
    vi.mocked(relayRelease).mockImplementation(async (_d, _r, bountyId) =>
      bountyId === 1n ? new Promise<string>(() => {}) : 'CONFIRMED',
    );

    const pass = relayerPass(deps(db), relayer, undefined, () => Date.now(), undefined, {
      budgetMs: 10 * 60_000,
      payoutTimeoutMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await pass).toBe(2);
    expect(updates.find((u) => u.where.id === 'slow')?.data.nextAttemptAt).toBeInstanceOf(Date);
  });

  it('stops starting new payouts once the pass budget is spent, and logs what remains', async () => {
    const { db } = fakeDb([
      { id: 'a', bountyId: 1n, createdAt: T0, attempts: 0 },
      { id: 'b', bountyId: 2n, createdAt: T0, attempts: 0 },
      { id: 'c', bountyId: 3n, createdAt: T0, attempts: 0 },
    ]);
    vi.mocked(relayRelease).mockImplementation(
      () => new Promise<string>((resolve) => setTimeout(() => resolve('CONFIRMED'), 50)),
    );
    const logs: { msg: string; x?: unknown }[] = [];

    const pass = relayerPass(deps(db), relayer, undefined, () => Date.now(), (msg, x) => logs.push({ msg, x }), {
      budgetMs: 100,
      payoutTimeoutMs: 10_000,
    });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await pass).toBe(2);
    expect(relayRelease).toHaveBeenCalledTimes(2);
    expect(logs).toContainEqual({ msg: 'relayer pass budget reached', x: { processed: 2, remaining: 1 } });
  });

  it('logs the age of the oldest due payout before it starts work', async () => {
    const { db } = fakeDb([{ id: 'old', bountyId: 1n, createdAt: new Date(T0.getTime() - 90_000), attempts: 0 }]);
    vi.mocked(relayRelease).mockResolvedValue('CONFIRMED');
    const logs: { msg: string; x?: unknown }[] = [];

    await relayerPass(deps(db), relayer, undefined, () => Date.now(), (msg, x) => logs.push({ msg, x }));

    expect(logs[0]).toEqual({ msg: 'relayer oldest due payout', x: { ageMs: 90_000, due: 1 } });
  });
});
