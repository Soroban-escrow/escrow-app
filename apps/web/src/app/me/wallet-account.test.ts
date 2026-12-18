import { describe, expect, it, vi } from 'vitest';
import { startAccountLookup, type WalletAccount } from './wallet-account';

/** A fake fetch whose responses resolve only when the test says so, like a slow Horizon. */
function delayedFetch(opts: { honourAbort: boolean }) {
  const pending = new Map<string, { resolve: (r: Response) => void; reject: (e: unknown) => void; signal?: AbortSignal }>();
  const fn = vi.fn((url: string | URL | Request, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const key = String(url);
    const signal = init?.signal ?? undefined;
    pending.set(key, { resolve, reject, signal });
    if (opts.honourAbort) signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));
  const respond = async (wallet: string, body: unknown, status = 200) => {
    pending.get(`/horizon/accounts/${wallet}`)!.resolve(Response.json(body, { status }));
    await new Promise((r) => setTimeout(r, 0));
  };
  return { fn: fn as unknown as typeof fetch, pending, respond };
}

const A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const B = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const accountA = { balances: [{ asset_type: 'native', balance: '1.0000000' }] };
const accountB = { balances: [{ asset_type: 'native', balance: '99.0000000' }] };

describe('startAccountLookup (#358)', () => {
  it('passes an AbortSignal and aborts it on cleanup', () => {
    const f = delayedFetch({ honourAbort: true });
    const stop = startAccountLookup(A, () => {}, f.fn);
    const signal = f.pending.get(`/horizon/accounts/${A}`)!.signal!;
    expect(signal.aborted).toBe(false);
    stop();
    expect(signal.aborted).toBe(true);
  });

  for (const honourAbort of [true, false]) {
    it(`ignores the previous wallet's late response (fetch ${honourAbort ? 'honours' : 'ignores'} the abort)`, async () => {
      const f = delayedFetch({ honourAbort });
      const results: WalletAccount[] = [];
      const stopA = startAccountLookup(A, (r) => results.push(r), f.fn);
      // The wallet changes before A's lookup answers.
      stopA();
      startAccountLookup(B, (r) => results.push(r), f.fn);
      await f.respond(B, accountB);
      // A's slow response arrives last and must not replace B's.
      if (!honourAbort) await f.respond(A, accountA);
      await new Promise((r) => setTimeout(r, 0));
      expect(results).toEqual([{ wallet: B, account: accountB }]);
    });
  }

  it('delivers nothing until the response arrives, so the page can show a loading state', async () => {
    const f = delayedFetch({ honourAbort: true });
    const onResult = vi.fn();
    startAccountLookup(A, onResult, f.fn);
    await new Promise((r) => setTimeout(r, 10));
    expect(onResult).not.toHaveBeenCalled();
    await f.respond(A, accountA);
    expect(onResult).toHaveBeenCalledWith({ wallet: A, account: accountA });
  });

  it('reports a failed lookup as no account for that wallet', async () => {
    const f = delayedFetch({ honourAbort: true });
    const onResult = vi.fn();
    startAccountLookup(A, onResult, f.fn);
    await f.respond(A, {}, 404);
    expect(onResult).toHaveBeenCalledWith({ wallet: A, account: null });
  });
});
