import { describe, expect, it, vi } from 'vitest';
import type { WalletReadiness } from '@skillescrow/shared/src/readiness';
import { startWalletReadinessLookup } from './readiness-lookup';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('startWalletReadinessLookup (#358)', () => {
  it('aborts and ignores a delayed response from a previous wallet after cleanup', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const signals: AbortSignal[] = [];

    const fetchMock = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return String(url).includes('GWALLET_A') ? first.promise : second.promise;
    }) as unknown as typeof fetch;

    const results: WalletReadiness[] = [];
    let loading = false;

    const cleanupA = startWalletReadinessLookup(
      'GWALLET_A',
      'Test SDF Network ; September 2015',
      {
        onStart: () => { loading = true; },
        onResult: (res) => {
          results.push(res);
          loading = false;
        },
      },
      fetchMock
    );
    expect(loading).toBe(true);

    // Wallet switches to B before A finishes
    cleanupA();
    expect(signals[0]?.aborted).toBe(true);

    const cleanupB = startWalletReadinessLookup(
      'GWALLET_B',
      'Test SDF Network ; September 2015',
      {
        onStart: () => { loading = true; },
        onResult: (res) => {
          results.push(res);
          loading = false;
        },
      },
      fetchMock
    );
    expect(loading).toBe(true);

    // B finishes first with a ready account (XLM + USDC trustline)
    second.resolve(
      new Response(
        JSON.stringify({
          balances: [
            { asset_type: 'native', balance: '10.0000000' },
            { asset_type: 'credit_alphanum4', asset_code: 'USDC', balance: '0.0000000' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    await new Promise((r) => setTimeout(r, 0));

    expect(loading).toBe(false);
    expect(results).toHaveLength(1);
    expect(results[0]?.ready).toBe(true);

    // Delayed response from stale wallet A arrives later (unfunded) — must be ignored
    first.resolve(new Response(null, { status: 404 }));
    await new Promise((r) => setTimeout(r, 0));

    expect(results).toHaveLength(1);
    expect(results[0]?.ready).toBe(true);
    cleanupB();
  });

  it('ignores rejection after cleanup without writing fallback readiness', async () => {
    const req = deferred<Response>();
    const fetchMock = vi.fn(() => req.promise) as unknown as typeof fetch;
    const onResult = vi.fn();

    const cleanup = startWalletReadinessLookup(
      'GWALLET_C',
      'Test SDF Network ; September 2015',
      { onResult },
      fetchMock
    );
    cleanup();

    req.reject(new DOMException('Aborted', 'AbortError'));
    await new Promise((r) => setTimeout(r, 0));

    expect(onResult).not.toHaveBeenCalled();
  });
});
