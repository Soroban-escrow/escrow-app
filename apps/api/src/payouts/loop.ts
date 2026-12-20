import type { Db } from '../db.js';
import { gaveUpError, maxAttemptsOf, relayRelease, type PayoutDeps } from './payout.js';
import type { RelayerPort } from './ports.js';
import { abortableSleep, loopDelayMs } from '../ops/loopTiming.js';

/** No payout waits longer than this between attempts. */
export const BACKOFF_CAP_MS = 5 * 60_000;

/**
 * Each retry waits between (1 - BACKOFF_JITTER) and 100% of its scheduled delay (#312), so
 * payouts that failed together during an RPC outage do not all retry at the same moment.
 */
export const BACKOFF_JITTER = 0.2;

/**
 * Delay before the next attempt of the same payout.
 *
 * Schedule: 2 s, 4 s, 8 s, ... doubling per attempt, capped at BACKOFF_CAP_MS. The jitter
 * shaves up to BACKOFF_JITTER off the scheduled value, so the result is never above the cap.
 * `random` returns a number in [0, 1); tests inject it.
 */
export const backoffMs = (attempts: number, random: () => number = Math.random): number => {
  const scheduled = Math.min(2 ** Math.max(attempts, 1) * 1000, BACKOFF_CAP_MS);
  return Math.round(scheduled * (1 - BACKOFF_JITTER * random()));
};

/** Bounds on one relayer pass (#311). */
export interface PassLimits {
  /** Start no new payout once the pass has run this long. */
  readonly budgetMs: number;
  /** Stop waiting on one payout after this long; it is retried with backoff. */
  readonly payoutTimeoutMs: number;
}

export const DEFAULT_PASS_LIMITS: PassLimits = { budgetMs: 2 * 60_000, payoutTimeoutMs: 90_000 };

/** A payout did not finish within its deadline. */
export class PayoutTimeoutError extends Error {
  readonly bountyId: bigint;
  readonly ms: number;

  constructor(bountyId: bigint, ms: number) {
    super(`payout for bounty ${bountyId} did not finish within ${ms} ms`);
    this.name = 'PayoutTimeoutError';
    this.bountyId = bountyId;
    this.ms = ms;
  }
}

/** Rejects with PayoutTimeoutError if `work` has not settled after `ms`. */
async function withDeadline<T>(work: Promise<T>, ms: number, bountyId: bigint): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PayoutTimeoutError(bountyId, ms)), ms);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One pass: process queued and submitted payouts one at a time (single signing account, so
 * sequence numbers never race). A payout that outlives `limits.payoutTimeoutMs` is recorded
 * as a transient failure and backs off. The pass stops starting new payouts once it has run
 * `limits.budgetMs`; the rest stay due for the next pass. Backoff deadlines live on the Payout
 * row, so a restart or deploy cannot make every backing-off payout retry at once. A payout
 * whose attempts reach `d.maxAttempts` (PAYOUT_MAX_ATTEMPTS) is marked FAILED with its last error,
 * which the alert collector reports, instead of retrying forever (#313).
 *
 * `retryAt` is an optional in-memory mirror kept for callers that observe it; the query and
 * the persisted `nextAttemptAt` are the source of truth.
 */
export async function relayerPass(
  d: PayoutDeps & { db: Db },
  r: RelayerPort,
  retryAt?: Map<string, number>,
  now = () => Date.now(),
  log?: (m: string, x?: unknown) => void,
  limits: PassLimits = DEFAULT_PASS_LIMITS,
): Promise<number> {
  const due = await d.db.payout.findMany({
    where: {
      status: { in: ['QUEUED', 'SUBMITTED'] },
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date(now()) } }],
    },
    orderBy: { createdAt: 'asc' },
    take: 20,
  });
  const startedAt = now();
  const maxAttempts = maxAttemptsOf(d);
  if (due.length > 0) {
    // due is oldest first, so its head is the oldest payout waiting on this pass.
    log?.('relayer oldest due payout', { ageMs: startedAt - due[0]!.createdAt.getTime(), due: due.length });
  }

  let n = 0;
  for (const p of due) {
    if (now() - startedAt >= limits.budgetMs) {
      log?.('relayer pass budget reached', { processed: n, remaining: due.length - n });
      break;
    }
    n++;
    try {
      const res = await withDeadline(relayRelease(d, r, p.bountyId), limits.payoutTimeoutMs, p.bountyId);
      retryAt?.delete(p.id);
      await d.db.payout.update({ where: { id: p.id }, data: { nextAttemptAt: null } });
      log?.('relayer', { bounty: String(p.bountyId), result: res });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      // relayRelease counts failed submissions itself; failures before that (RPC reads, timeouts) are
      // counted here, so every failed pass over a payout counts exactly once (#313).
      const row = await d.db.payout.findUnique({ where: { id: p.id }, select: { attempts: true } });
      const attempts = Math.max(row?.attempts ?? 0, p.attempts + 1);
      if (attempts >= maxAttempts) {
        retryAt?.delete(p.id);
        // guarded: never overwrite a payout that settled (or was failed) while this one errored
        await d.db.payout.updateMany({
          where: { id: p.id, status: { in: ['QUEUED', 'SUBMITTED'] } },
          data: { status: 'FAILED', attempts, nextAttemptAt: null, lastError: gaveUpError(attempts, error) },
        });
        log?.('relayer gave up on payout', { bounty: String(p.bountyId), attempts, error });
        continue;
      }
      const next = now() + backoffMs(attempts);
      retryAt?.set(p.id, next);
      await d.db.payout.update({ where: { id: p.id }, data: { nextAttemptAt: new Date(next), attempts, lastError: error } });
      log?.('relayer transient failure', { bounty: String(p.bountyId), attempts, maxAttempts, nextAt: new Date(next).toISOString(), error });
    }
  }
  return n;
}

export async function runRelayer(d: PayoutDeps & { db: Db }, r: RelayerPort, signal: AbortSignal, intervalMs = 5000, log?: (m: string, x?: unknown) => void) {
  // No in-memory backoff state: a fresh process reads nextAttemptAt from the DB.
  // Consecutive failed passes stretch the wait up to a cap (#85); a successful pass resets it.
  let consecutiveFailures = 0;
  while (!signal.aborted) {
    try {
      await relayerPass(d, r, undefined, Date.now, log);
      consecutiveFailures = 0;
    } catch (e) {
      consecutiveFailures++;
      log?.('relayer pass failed', { error: e instanceof Error ? e.message : String(e), consecutiveFailures });
    }
    await abortableSleep(loopDelayMs(consecutiveFailures, intervalMs), signal);
  }
}
