import { checkWalletBalances, type WalletReadiness } from '@skillescrow/shared/src/readiness';

export function horizonAccountUrl(wallet: string, passphrase: string): string {
  const horizonUrl = passphrase.includes('Test')
    ? 'https://horizon-testnet.stellar.org'
    : 'https://horizon.stellar.org';
  return `${horizonUrl}/accounts/${encodeURIComponent(wallet)}`;
}

export interface ReadinessLookupCallbacks {
  onStart?: () => void;
  onResult: (readiness: WalletReadiness) => void;
}

/**
 * Fetches Horizon account balances for `wallet` with an AbortController.
 * Returns a cleanup function that aborts the request and ignores any late resolution.
 */
export function startWalletReadinessLookup(
  wallet: string,
  passphrase: string,
  callbacks: ReadinessLookupCallbacks,
  fetchImpl: typeof fetch = fetch
): () => void {
  const controller = new AbortController();
  let cancelled = false;
  callbacks.onStart?.();

  fetchImpl(horizonAccountUrl(wallet, passphrase), { signal: controller.signal })
    .then((r) => (r.ok ? r.json() : null))
    .then((acc) => {
      if (cancelled || controller.signal.aborted) return;
      callbacks.onResult(checkWalletBalances(acc?.balances, 'USDC'));
    })
    .catch(() => {
      if (cancelled || controller.signal.aborted) return;
      callbacks.onResult(checkWalletBalances(undefined, 'USDC'));
    });

  return () => {
    cancelled = true;
    controller.abort();
  };
}
