import type { HorizonAccount } from '@skillescrow/shared/src/readiness';
import { horizonAccountPath } from '../../lib/network';

/** The Horizon account of one wallet, tagged with that wallet so a result is never shown under another address. */
export interface WalletAccount { wallet: string; account: HorizonAccount | null }

/**
 * Looks up a wallet's Horizon account for the payout readiness check (#358).
 *
 * Returns a cleanup that aborts the request. After cleanup, `onResult` is never called, even if the response
 * (or a fetch that ignores the signal) still arrives, so a slow lookup for a previous wallet cannot overwrite the
 * result for the current one. A failed lookup reports `account: null`.
 */
export function startAccountLookup(
  wallet: string,
  onResult: (result: WalletAccount) => void,
  fetchFn: typeof fetch = fetch,
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  // Same-origin: next.config.mjs forwards this to the Horizon of the configured network.
  fetchFn(horizonAccountPath(wallet), { signal })
    .then((r) => (r.ok ? (r.json() as Promise<HorizonAccount>) : null))
    .catch(() => null)
    .then((account) => {
      if (!signal.aborted) onResult({ wallet, account });
    });
  return () => controller.abort();
}
