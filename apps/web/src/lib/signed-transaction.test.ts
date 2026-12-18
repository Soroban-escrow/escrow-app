import { describe, expect, it, vi } from 'vitest';
import { BUILD_FAILED, GENERIC_FAILURE, runSignedTransaction, signedTxErrorText, SUBMIT_FAILED, SUBMIT_URL, type SignedTxStatus, type SignedTxWallet } from './signed-transaction';
import { CONTRACT_ERROR_TEXT } from './errors';
import { WalletUxError } from './wallet-error';

const PASSPHRASE = 'Test SDF Network ; September 2015';
const ADDRESS = 'GFAKEWALLET';

/** A scripted wallet: records calls, can decline either step, and "signs" by prefixing the XDR. */
function fakeWallet(opts: { address?: string; decline?: 'connect' | 'sign' } = {}): SignedTxWallet & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async connect(passphrase) {
      calls.push(`connect:${passphrase}`);
      if (opts.decline === 'connect') throw new WalletUxError('Freighter access was declined.');
      return opts.address ?? ADDRESS;
    },
    async signTx(xdr, address, passphrase) {
      calls.push(`sign:${xdr}:${address}:${passphrase}`);
      if (opts.decline === 'sign') throw new WalletUxError('Signing was declined.');
      return `signed:${xdr}`;
    },
  };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake API: answers the build route and the submit route, and records the requests. */
function fakeApi(build: Response | (() => Response), submit: Response | (() => Response) = json(200, { hash: 'tx-hash' })) {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, init });
    const r = url === SUBMIT_URL ? submit : build;
    return typeof r === 'function' ? r() : r;
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}

const request = { csrfToken: 'csrf-1', buildUrl: '/api/bounties/1/release/build' };

describe('runSignedTransaction (#275)', () => {
  it('connects, builds, signs and submits in order and returns the hash', async () => {
    const wallet = fakeWallet();
    const { fetchImpl, requests } = fakeApi(json(200, { xdr: 'unsigned' }));
    const steps: SignedTxStatus[] = [];
    const result = await runSignedTransaction(
      { ...request, buildBody: (address) => ({ address, relayerAllowed: true }), submitBody: { intentId: 'i1' } },
      { wallet, passphrase: PASSPHRASE, fetch: fetchImpl },
      (s) => steps.push(s),
    );
    expect(result).toEqual({ hash: 'tx-hash', address: ADDRESS });
    expect(steps).toEqual(['connecting', 'building', 'signing', 'submitting', 'submitted']);
    expect(wallet.calls).toEqual([`connect:${PASSPHRASE}`, `sign:unsigned:${ADDRESS}:${PASSPHRASE}`]);
    expect(requests.map((r) => r.url)).toEqual(['/api/bounties/1/release/build', SUBMIT_URL]);
    expect(JSON.parse(String(requests[0]!.init!.body))).toEqual({ address: ADDRESS, relayerAllowed: true });
    expect(JSON.parse(String(requests[1]!.init!.body))).toEqual({ intentId: 'i1', xdr: 'signed:unsigned', address: ADDRESS });
    for (const r of requests) expect((r.init!.headers as Record<string, string>)['x-csrf-token']).toBe('csrf-1');
  });

  it('sends an empty build body by default', async () => {
    const { fetchImpl, requests } = fakeApi(json(200, { xdr: 'x' }));
    await runSignedTransaction(request, { wallet: fakeWallet(), passphrase: PASSPHRASE, fetch: fetchImpl });
    expect(requests[0]!.init!.body).toBe('{}');
  });

  it('stops before building when the wallet declines access', async () => {
    const { fetchImpl } = fakeApi(json(200, { xdr: 'x' }));
    await expect(runSignedTransaction(request, { wallet: fakeWallet({ decline: 'connect' }), passphrase: PASSPHRASE, fetch: fetchImpl })).rejects.toThrow('Freighter access was declined.');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('stops before building when the address check fails', async () => {
    const { fetchImpl } = fakeApi(json(200, { xdr: 'x' }));
    const verifyAddress = (a: string) => { if (a !== 'GOTHER') throw new WalletUxError('Connect the wallet that funded this bounty.'); };
    await expect(runSignedTransaction({ ...request, verifyAddress }, { wallet: fakeWallet(), passphrase: PASSPHRASE, fetch: fetchImpl })).rejects.toThrow('Connect the wallet');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('maps build errors through errorText, passing the API message through for unknown codes', async () => {
    const deps = (build: Response) => ({ wallet: fakeWallet(), passphrase: PASSPHRASE, fetch: fakeApi(build).fetchImpl });
    await expect(runSignedTransaction(request, deps(json(422, { error: { code: 'contract_InvalidStatus', message: 'x' } })))).rejects.toThrow(CONTRACT_ERROR_TEXT.InvalidStatus);
    await expect(runSignedTransaction(request, deps(json(400, { error: { code: 'bad_request', message: 'a winner address is required' } })))).rejects.toThrow('a winner address is required');
    await expect(runSignedTransaction(request, deps(new Response('<html>502</html>', { status: 502 })))).rejects.toThrow(BUILD_FAILED);
  });

  it('does not submit when signing is declined', async () => {
    const { fetchImpl, requests } = fakeApi(json(200, { xdr: 'x' }));
    await expect(runSignedTransaction(request, { wallet: fakeWallet({ decline: 'sign' }), passphrase: PASSPHRASE, fetch: fetchImpl })).rejects.toThrow('Signing was declined.');
    expect(requests.map((r) => r.url)).not.toContain(SUBMIT_URL);
  });

  it('maps every submit failure through errorText with the same fallback', async () => {
    const deps = (submit: Response) => ({ wallet: fakeWallet(), passphrase: PASSPHRASE, fetch: fakeApi(json(200, { xdr: 'x' }), submit).fetchImpl });
    await expect(runSignedTransaction(request, deps(json(400, { error: { code: 'Error(Contract, #6)' } })))).rejects.toThrow(WalletUxError);
    await expect(runSignedTransaction(request, deps(json(502, { error: { code: 'tx_failed' } })))).rejects.toThrow(SUBMIT_FAILED);
    await expect(runSignedTransaction(request, deps(new Response('oops', { status: 500 })))).rejects.toThrow(SUBMIT_FAILED);
  });

  it('returns a null hash when the API does not send one', async () => {
    const { fetchImpl } = fakeApi(json(200, { xdr: 'x' }), json(200, {}));
    expect((await runSignedTransaction(request, { wallet: fakeWallet(), passphrase: PASSPHRASE, fetch: fetchImpl })).hash).toBeNull();
  });
});

describe('signedTxErrorText', () => {
  it('keeps wallet and API text and hides unexpected errors', () => {
    expect(signedTxErrorText(new WalletUxError('Signing was declined.'))).toBe('Signing was declined.');
    expect(signedTxErrorText(new TypeError('Failed to fetch'))).toBe(GENERIC_FAILURE);
    expect(signedTxErrorText(new TypeError('x'), 'Nothing was charged.')).toBe('Nothing was charged.');
  });
});
