/**
 * The Stellar network the web app talks to: its label, passphrase, Horizon URL and explorer link template.
 *
 * `NEXT_PUBLIC_STELLAR_NETWORK` picks the defaults for everything. The other variables override one value
 * each, and an override that belongs to a different known network is refused, so the label, the passphrase
 * Freighter is checked against, Horizon and the explorer can never point at different networks.
 *
 * Plain JavaScript so `next.config.mjs` can run the same check when the app builds or starts.
 */

/** @typedef {{ name: string; label: string; passphrase: string; horizonUrl: string; explorerTxTemplate: string }} StellarNetwork */

/** @type {Record<string, Omit<StellarNetwork, 'name' | 'label'>>} */
export const KNOWN_NETWORKS = {
  testnet: {
    passphrase: 'Test SDF Network ; September 2015',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    explorerTxTemplate: 'https://stellar.expert/explorer/testnet/tx/{hash}',
  },
  public: {
    passphrase: 'Public Global Stellar Network ; September 2015',
    horizonUrl: 'https://horizon.stellar.org',
    explorerTxTemplate: 'https://stellar.expert/explorer/public/tx/{hash}',
  },
  futurenet: {
    passphrase: 'Test SDF Future Network ; October 2022',
    horizonUrl: 'https://horizon-futurenet.stellar.org',
    explorerTxTemplate: 'https://horizon-futurenet.stellar.org/transactions/{hash}',
  },
  local: {
    passphrase: 'Standalone Network ; February 2017',
    horizonUrl: 'http://localhost:8000',
    explorerTxTemplate: 'http://localhost:8000/transactions/{hash}',
  },
};

/** Other names people use for the same networks. */
const ALIASES = { mainnet: 'public', pubnet: 'public', standalone: 'local' };

/** Explorer path segments that identify a network, e.g. `/explorer/testnet/`. */
const EXPLORER_SEGMENTS = { testnet: 'testnet', public: 'public', futurenet: 'futurenet' };

export class NetworkConfigError extends Error {
  name = 'NetworkConfigError';
}

const clean = (/** @type {string | undefined} */ value) => {
  const v = value?.trim();
  return v ? v : undefined;
};

/** @param {string} url */
function hostOf(url) {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    throw new NetworkConfigError(`NEXT_PUBLIC_HORIZON_URL is not a valid URL: ${url}`);
  }
}

/** @param {string} name */
function canonical(name) {
  const lower = name.toLowerCase();
  return /** @type {Record<string, string>} */ (ALIASES)[lower] ?? lower;
}

/**
 * Resolves the network from the environment, or throws a NetworkConfigError when the values contradict each other.
 *
 * @param {{
 *   NEXT_PUBLIC_STELLAR_NETWORK?: string;
 *   NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE?: string;
 *   NEXT_PUBLIC_HORIZON_URL?: string;
 *   NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE?: string;
 * }} env
 * @returns {StellarNetwork}
 */
export function resolveNetwork(env) {
  const requested = clean(env.NEXT_PUBLIC_STELLAR_NETWORK);
  const passphrase = clean(env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE);
  const horizonUrl = clean(env.NEXT_PUBLIC_HORIZON_URL)?.replace(/\/+$/, '');
  const explorerTxTemplate = clean(env.NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE);

  const byPassphrase = passphrase ? Object.keys(KNOWN_NETWORKS).find((n) => KNOWN_NETWORKS[n]?.passphrase === passphrase) : undefined;
  // Without an explicit network, a known passphrase still selects its network (older deployments set only the passphrase).
  const name = requested ? canonical(requested) : byPassphrase ?? 'testnet';
  const known = Object.hasOwn(KNOWN_NETWORKS, name) ? KNOWN_NETWORKS[name] : undefined;
  const problems = [];

  if (known) {
    if (byPassphrase && byPassphrase !== name) {
      problems.push(`NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE is the ${byPassphrase} passphrase, but NEXT_PUBLIC_STELLAR_NETWORK is ${name}`);
    }
    if (horizonUrl) {
      const host = hostOf(horizonUrl);
      // Only SDF's public Horizon hosts identify a network; a local Horizon (e.g. quickstart) can serve any of them.
      const other = Object.keys(KNOWN_NETWORKS).find((n) => n !== name && n !== 'local' && hostOf(KNOWN_NETWORKS[n]?.horizonUrl ?? '') === host);
      if (other) problems.push(`NEXT_PUBLIC_HORIZON_URL points at ${other} Horizon, but the network is ${name}`);
    }
    if (explorerTxTemplate) {
      const other = Object.entries(EXPLORER_SEGMENTS).find(([n, seg]) => n !== name && explorerTxTemplate.includes(`/explorer/${seg}/`))?.[0];
      if (other) problems.push(`NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE links to the ${other} explorer, but the network is ${name}`);
    }
  } else {
    if (!passphrase) problems.push(`NEXT_PUBLIC_STELLAR_NETWORK=${requested} is not a known network; set NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE for it`);
    if (!horizonUrl) problems.push(`NEXT_PUBLIC_STELLAR_NETWORK=${requested} is not a known network; set NEXT_PUBLIC_HORIZON_URL for it`);
    if (byPassphrase) problems.push(`NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE is the ${byPassphrase} passphrase; set NEXT_PUBLIC_STELLAR_NETWORK=${byPassphrase}`);
  }
  if (horizonUrl) hostOf(horizonUrl);
  if (explorerTxTemplate && !explorerTxTemplate.includes('{hash}')) {
    problems.push('NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE must contain {hash}');
  }
  if (problems.length > 0) throw new NetworkConfigError(`Stellar network configuration is inconsistent:\n- ${problems.join('\n- ')}`);

  const resolvedHorizon = /** @type {string} */ (horizonUrl ?? known?.horizonUrl);
  return {
    name,
    label: name,
    passphrase: /** @type {string} */ (passphrase ?? known?.passphrase),
    horizonUrl: resolvedHorizon,
    explorerTxTemplate: explorerTxTemplate ?? known?.explorerTxTemplate ?? `${resolvedHorizon}/transactions/{hash}`,
  };
}

/**
 * Non-fatal problems with a resolved network, logged when the app builds or starts (#362). The hard check in
 * `resolveNetwork` only recognises `/explorer/<network>/` paths; this also catches other testnet explorers, so a
 * mainnet deployment never silently links real transactions to a testnet explorer.
 *
 * @param {StellarNetwork} network
 * @returns {string[]}
 */
export function networkWarnings(network) {
  const warnings = [];
  if (network.name === 'public' && /testnet/i.test(network.explorerTxTemplate)) {
    warnings.push(`NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE (${network.explorerTxTemplate}) looks like a testnet explorer, but the network is public; transaction links would point at testnet`);
  }
  return warnings;
}
