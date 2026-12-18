export interface StellarNetwork {
  /** Canonical network name: testnet, public, futurenet, local, or a custom name. */
  name: string;
  /** Short label shown in the header. */
  label: string;
  passphrase: string;
  /** Horizon base URL, without a trailing slash. */
  horizonUrl: string;
  /** Transaction link template; `{hash}` is replaced with the transaction hash. */
  explorerTxTemplate: string;
}

export interface NetworkEnv {
  NEXT_PUBLIC_STELLAR_NETWORK?: string;
  NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE?: string;
  NEXT_PUBLIC_HORIZON_URL?: string;
  NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE?: string;
}

export declare const KNOWN_NETWORKS: Record<string, Omit<StellarNetwork, 'name' | 'label'>>;

export declare class NetworkConfigError extends Error {}

export declare function resolveNetwork(env: NetworkEnv): StellarNetwork;

export declare function networkWarnings(network: StellarNetwork): string[];
