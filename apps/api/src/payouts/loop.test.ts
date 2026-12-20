import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { relayRelease } from './payout.js';
import { BACKOFF_CAP_MS, BACKOFF_JITTER, backoffMs, relayerPass } from './loop.js';

vi.mock('./payout.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./payout.js')>()), relayRelease: vi.fn() }));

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
type Row = { id: string; bountyId: bigint; createdAt: Date; attempts: number; status?: string };
type Write = { where: { id: string; status?: unknown }; data: Record<string, unknown> };
function fakeDb(rows: Row[]) {
  const updates: Write[] = [];
  const guarded: Write[] = [];
  const db = {
    payout: {
      findMany: async () => rows,
      // the row as it is now: relayRelease may have counted the attempt already
      findUnique: async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null,
      update: async (args: Write) => {
        updates.push(args);
        return {};
      },
      updateMany: async (args: Write) => {
        guarded.push(args);
        return { count: 1 };
      },
    },
  };
  return { db, updates, guarded };
}

const deps = (db: unknown, maxAttempts?: number) => ({ db, chain: {}, notifier: {}, webUrl: '', ...(maxAttempts ? { maxAttempts } : {}) }) as never;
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

describe('relayerPass attempt limit (#313)', () => {
  beforeEach(() => {
    vi.mocked(relayRelease).mockReset();
    vi.mocked(relayRelease).mockRejectedValue(new Error('rpc unavailable'));
  });

  it('counts a failure that relayRelease did not count and backs off while under the limit', async () => {
    const { db, updates, guarded } = fakeDb([{ id: 'p', bountyId: 1n, createdAt: T0, attempts: 10 }]);

    await relayerPass(deps(db, 12), relayer, undefined, () => T0.getTime());

    expect(guarded).toHaveLength(0);
    expect(updates[0]!.data).toMatchObject({ attempts: 11, lastError: 'rpc unavailable' });
    expect(updates[0]!.data.nextAttemptAt).toBeInstanceOf(Date);
  });

  it('marks the payout FAILED with its last error once it reaches PAYOUT_MAX_ATTEMPTS', async () => {
    const { db, updates, guarded } = fakeDb([{ id: 'p', bountyId: 7n, createdAt: T0, attempts: 11 }]);
    const logs: string[] = [];

    await relayerPass(deps(db, 12), relayer, undefined, () => T0.getTime(), (m) => logs.push(m));

    expect(updates).toHaveLength(0);
    expect(guarded).toEqual([{
      where: { id: 'p', status: { in: ['QUEUED', 'SUBMITTED'] } },
      data: { status: 'FAILED', attempts: 12, nextAttemptAt: null, lastError: 'gave up after 12 attempts: rpc unavailable' },
    }]);
    expect(logs).toContain('relayer gave up on payout');
  });

  it('does not count a failure twice when relayRelease already recorded it', async () => {
    const rows: Row[] = [{ id: 'p', bountyId: 1n, createdAt: T0, attempts: 3 }];
    const { db, updates } = fakeDb(rows);
    vi.mocked(relayRelease).mockImplementation(async () => {
      rows[0] = { ...rows[0]!, attempts: 4 }; // what fail() in payout.ts writes before rethrowing
      throw new Error('submit failed');
    });

    await relayerPass(deps(db, 12), relayer, undefined, () => T0.getTime());

    expect(updates[0]!.data.attempts).toBe(4);
  });

  it('defaults to 12 attempts', async () => {
    const under = fakeDb([{ id: 'p', bountyId: 1n, createdAt: T0, attempts: 10 }]);
    await relayerPass(deps(under.db), relayer, undefined, () => T0.getTime());
    expect(under.guarded).toHaveLength(0);

    const at = fakeDb([{ id: 'p', bountyId: 1n, createdAt: T0, attempts: 11 }]);
    await relayerPass(deps(at.db), relayer, undefined, () => T0.getTime());
    expect(at.guarded[0]!.data.status).toBe('FAILED');
  });
});
