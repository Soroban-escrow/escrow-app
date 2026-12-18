/**
 * Timing helpers for the long-running indexer and relayer loops.
 *
 * `abortableSleep` resolves early when its signal aborts, so a SIGTERM never waits out a full
 * poll interval (#86). `loopDelayMs` spaces out retries of a loop that keeps failing: a healthy
 * loop waits the normal interval, and each consecutive failure doubles the wait up to a cap, so
 * a degraded RPC is not hammered every few seconds (#85).
 */

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

export const LOOP_BACKOFF_CAP_MS = 5 * 60_000;

/** Delay before the next pass: `intervalMs` after success, doubling per consecutive failure up to the cap. */
export function loopDelayMs(consecutiveFailures: number, intervalMs: number, capMs = LOOP_BACKOFF_CAP_MS): number {
  if (consecutiveFailures <= 0) return intervalMs;
  return Math.min(capMs, intervalMs * 2 ** Math.min(consecutiveFailures, 30));
}
