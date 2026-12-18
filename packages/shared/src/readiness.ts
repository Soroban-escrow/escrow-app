import { fromBaseUnits, toBaseUnits } from './amounts.js';

/** Stellar base reserve: 0.5 XLM, in stroops (7 decimals). */
const BASE_RESERVE_STROOPS = 5_000_000n;

export type PayoutToken = 'USDC' | 'XLM';

/** A Horizon balance entry. Both camelCase and Horizon's snake_case field names are accepted. */
export interface WalletBalance {
  assetType?: string;
  asset_type?: string;
  code?: string;
  asset_code?: string;
  issuer?: string;
  asset_issuer?: string;
  balance: string;
}

/** The parts of a Horizon `/accounts/{id}` response that readiness needs. */
export interface HorizonAccount {
  balances?: WalletBalance[];
  subentry_count?: number;
  num_sponsoring?: number;
  num_sponsored?: number;
}

export interface ReadinessOptions {
  /** Expected USDC issuer. When set, a USDC trustline from any other issuer does not count. */
  usdcIssuer?: string;
}

export interface TokenReadiness {
  token: PayoutToken;
  ready: boolean;
  warnings: string[];
}

export interface WalletReadiness {
  funded: boolean;
  hasXlm: boolean;
  hasUsdcTrustline: boolean;
  xlmBalance: string;
  usdcBalance?: string;
  /** Minimum XLM the account must keep, as a decimal string. */
  minimumBalance: string;
  tokens: TokenReadiness[];
  ready: boolean;
  warnings: string[];
}

const assetTypeOf = (b: WalletBalance) => b.assetType ?? b.asset_type;
const assetCodeOf = (b: WalletBalance) => b.code ?? b.asset_code;
const assetIssuerOf = (b: WalletBalance) => b.issuer ?? b.asset_issuer;

/** Parses a Horizon amount into stroops. Malformed or missing amounts count as zero. */
function stroops(amount: string | undefined): bigint {
  if (!amount) return 0n;
  try {
    return toBaseUnits(amount);
  } catch {
    return 0n;
  }
}

/**
 * Minimum balance in stroops: (2 + entries) × base reserve, where entries are the account's
 * subentries plus sponsored-for-others minus sponsored-by-others, never below zero.
 */
export function minimumBalanceStroops(account: HorizonAccount): bigint {
  const entries =
    BigInt(account.subentry_count ?? 0) + BigInt(account.num_sponsoring ?? 0) - BigInt(account.num_sponsored ?? 0);
  return (2n + (entries > 0n ? entries : 0n)) * BASE_RESERVE_STROOPS;
}

/**
 * Checks whether a Horizon account can receive the requested payout tokens.
 * `tokens` may be a single token, a list, or 'ALL' (USDC and XLM). The wallet is ready only when
 * every requested token is ready, and each token gets its own line of readiness and warnings.
 */
export function checkWalletBalances(
  account?: HorizonAccount | WalletBalance[] | null,
  tokens: PayoutToken | PayoutToken[] | 'ALL' = 'ALL',
  options: ReadinessOptions = {},
): WalletReadiness {
  const requested: PayoutToken[] = tokens === 'ALL' ? ['USDC', 'XLM'] : Array.isArray(tokens) ? tokens : [tokens];
  const wanted = requested.length > 0 ? requested : ['USDC'];
  const info: HorizonAccount = Array.isArray(account) ? { balances: account } : (account ?? {});
  const balances = info.balances ?? [];

  if (!account || balances.length === 0) {
    const warning = 'Account is not funded on the Stellar network yet. Fund it with XLM first.';
    return {
      funded: false,
      hasXlm: false,
      hasUsdcTrustline: false,
      xlmBalance: '0',
      minimumBalance: fromBaseUnits(BASE_RESERVE_STROOPS * 2n, 7, 2),
      tokens: wanted.map((token) => ({ token, ready: false, warnings: [warning] })),
      ready: false,
      warnings: [warning],
    };
  }

  const minimum = minimumBalanceStroops(info);
  const native = balances.find((b) => assetTypeOf(b) === 'native');
  const xlmBalance = native?.balance ?? '0';
  const hasXlm = stroops(xlmBalance) >= minimum;

  const usdcAssets = balances.filter((b) => assetCodeOf(b) === 'USDC');
  const usdc = usdcAssets.find((b) => !options.usdcIssuer || assetIssuerOf(b) === options.usdcIssuer);
  const hasUsdcTrustline = !!usdc;
  const usdcBalance = usdc?.balance;
  const otherIssuer = usdcAssets.length > 0 && !usdc ? assetIssuerOf(usdcAssets[0]!) : undefined;

  const reserveWarning =
    stroops(xlmBalance) === 0n
      ? 'Account has 0 XLM balance.'
      : `Account holds ${xlmBalance} XLM but must keep at least ${fromBaseUnits(minimum, 7, 2)} XLM (Stellar minimum balance).`;

  const usdcMissing = otherIssuer
    ? `No USDC trustline from the expected issuer ${options.usdcIssuer}. Your USDC trustline is from ${otherIssuer}, which escrow payouts do not use.`
    : 'No USDC trustline established. Add USDC trustline in your wallet to receive USDC payouts.';

  const perToken: TokenReadiness[] = wanted.map((token) => {
    if (token === 'XLM') {
      return { token, ready: hasXlm, warnings: hasXlm ? [] : [reserveWarning] };
    }
    const warnings: string[] = [];
    if (!hasUsdcTrustline) warnings.push(usdcMissing);
    if (!hasXlm) warnings.push(reserveWarning);
    return { token, ready: hasUsdcTrustline && hasXlm, warnings };
  });

  return {
    funded: true,
    hasXlm,
    hasUsdcTrustline,
    xlmBalance,
    usdcBalance,
    minimumBalance: fromBaseUnits(minimum, 7, 2),
    tokens: perToken,
    ready: perToken.every((t) => t.ready),
    warnings: Array.from(new Set(perToken.flatMap((t) => t.warnings))),
  };
}
