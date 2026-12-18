import { resolveNetwork, type StellarNetwork } from '../../network-config.mjs';

export type { StellarNetwork };

/**
 * The one place the web app reads its Stellar network settings.
 *
 * Each variable is read by its literal name so Next.js inlines it into the browser bundle. The values are
 * resolved on every call (it is cheap) so tests can stub the environment; `next.config.mjs` runs the same
 * resolution at build and start, so a contradictory configuration never gets this far.
 */
export function stellarNetwork(): StellarNetwork {
  return resolveNetwork({
    NEXT_PUBLIC_STELLAR_NETWORK: process.env.NEXT_PUBLIC_STELLAR_NETWORK,
    NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE,
    NEXT_PUBLIC_HORIZON_URL: process.env.NEXT_PUBLIC_HORIZON_URL,
    NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE: process.env.NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE,
  });
}

/** Freighter must be on this network before anything is signed. */
export const networkPassphrase = (): string => stellarNetwork().passphrase;

/** Label shown in the header. */
export const networkLabel = (): string => stellarNetwork().label;

/** Link to a transaction in the configured explorer. */
export const explorerTxUrl = (hash: string): string =>
  stellarNetwork().explorerTxTemplate.replace('{hash}', encodeURIComponent(hash));

/**
 * Same-origin path for a Horizon account lookup. `next.config.mjs` rewrites `/horizon/accounts/:id` to the
 * configured Horizon, so the browser never calls a third party directly and the CSP stays `connect-src 'self'`.
 */
export const horizonAccountPath = (account: string): string => `/horizon/accounts/${encodeURIComponent(account)}`;
