import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { abortableSleep, loopDelayMs, LOOP_BACKOFF_CAP_MS } from '../src/ops/loopTiming.js';

describe('loopDelayMs (#85)', () => {
  it('uses the normal interval while passes succeed', () => {
    expect(loopDelayMs(0, 5000)).toBe(5000);
  });

  it('doubles the wait for each consecutive failure', () => {
    expect(loopDelayMs(1, 5000)).toBe(10_000);
    expect(loopDelayMs(2, 5000)).toBe(20_000);
    expect(loopDelayMs(3, 5000)).toBe(40_000);
  });

  it('never waits longer than the cap', () => {
    expect(loopDelayMs(50, 5000)).toBe(LOOP_BACKOFF_CAP_MS);
    expect(loopDelayMs(40, 5000, 60_000)).toBe(60_000);
  });
});

describe('abortableSleep (#86)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('resolves after the full delay when nothing aborts', async () => {
    const ac = new AbortController();
    let done = false;
    const p = abortableSleep(5000, ac.signal).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(4999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resolves immediately on abort and leaves no timer behind', async () => {
    const ac = new AbortController();
    const p = abortableSleep(60_000, ac.signal);
    ac.abort();
    await p;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resolves at once when the signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    await abortableSleep(60_000, ac.signal);
    expect(vi.getTimerCount()).toBe(0);
  });
});
