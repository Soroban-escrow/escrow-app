import { describe, expect, it, vi } from 'vitest';
import { NO_ACCOUNT_REASON, NO_TRUSTLINE_REASON, trustlineCheck } from '../src/chain/client.js';
import { loadCommandLimits, loadConfig, type ContractLimitsReader } from '../src/config.js';
import { collectAlerts } from '../src/ops/alerts.js';
import { METRICS_KEY, RELAYER_BALANCE_FIELD, recordRelayerBalance, renderMetrics, type MetricsSnapshot } from '../src/ops/metrics.js';
import { PAYOUT_MAX_ATTEMPTS_DEFAULT, relayRelease, type PayoutDeps } from '../src/payouts/payout.js';
import type { ChainBounty, RelayerPort } from '../src/payouts/ports.js';

const env = {
  DATABASE_URL: 'postgresql://unused',
  BOUNTY_CONTRACT_ID: 'CCEKBPYCWKNTXIQLXJHVAF7RYGUZZ6MITA7VVJBOK5BHXUO44ELZ4F4V',
  SESSION_SECRET: 's'.repeat(32),
  CSRF_SECRET: 'c'.repeat(32),
  GITHUB_WEBHOOK_SECRET: 'hooksecret',
};

describe('PAYOUT_MAX_ATTEMPTS (#313)', () => {
  it('defaults to 12 and can be configured', () => {
    expect(PAYOUT_MAX_ATTEMPTS_DEFAULT).toBe(12);
    expect(loadConfig(env).PAYOUT_MAX_ATTEMPTS).toBe(12);
    expect(loadConfig({ ...env, PAYOUT_MAX_ATTEMPTS: '3' }).PAYOUT_MAX_ATTEMPTS).toBe(3);
    expect(() => loadConfig({ ...env, PAYOUT_MAX_ATTEMPTS: '0' })).toThrow(/PAYOUT_MAX_ATTEMPTS/);
  });

  it('the alert collector names each payout that stopped retrying, with its last error', async () => {
    const db = {
      payout: {
        count: async () => 1,
        findMany: async ({ where }: { where: { status: unknown; lastError?: unknown } }) =>
          where.status === 'FAILED' && where.lastError ? [{ bountyId: 42n, lastError: 'gave up after 12 attempts: rpc unavailable' }] : [],
      },
      indexerCursor: { findUnique: async () => null },
      dispute: { count: async () => 0 },
    } as never;

    const alerts = await collectAlerts({ db, minRelayerXlm: 50 });

    expect(alerts).toContainEqual(expect.stringContaining('1 payout(s) FAILED'));
    expect(alerts).toContainEqual(expect.stringMatching(/Payout for bounty 42 stopped retrying: gave up after 12 attempts: rpc unavailable .*#alert-payout-gave-up/));
  });
});

const quietDb = {
  payout: { count: async () => 0, findMany: async () => [] },
  indexerCursor: { findUnique: async () => null },
  dispute: { count: async () => 0 },
} as never;

function snapshot(over: Partial<MetricsSnapshot> = {}): MetricsSnapshot {
  return {
    latestLedger: 10, indexerLedger: 10, payouts: {}, reviewVerdicts: {},
    webhookQueue: { waiting: 0, active: 0, delayed: 0, failed: 0 },
    reviewQueue: { waiting: 0, active: 0, delayed: 0, failed: 0 },
    jobCounters: {}, ...over,
  };
}

describe('relayer_xlm_balance gauge (#314)', () => {
  it('is exposed as a gauge with the last recorded balance', () => {
    const out = renderMetrics(snapshot({ relayerXlmBalance: 123.4567 }));
    expect(out).toContain('# TYPE skillescrow_relayer_xlm_balance gauge\n');
    expect(out).toContain('\nskillescrow_relayer_xlm_balance 123.4567\n');
  });

  it('has no sample until a balance has been recorded (unknown is not zero)', () => {
    const out = renderMetrics(snapshot({ relayerXlmBalance: null }));
    expect(out).toContain('# HELP skillescrow_relayer_xlm_balance');
    expect(out).not.toMatch(/^skillescrow_relayer_xlm_balance /m);
  });

  it('the alert pass records the balance it read, whether or not it alerts', async () => {
    const hset = vi.fn(async () => 1);
    const record = (xlm: number) => recordRelayerBalance({ hset } as never, xlm);

    expect(await collectAlerts({ db: quietDb, minRelayerXlm: 50, relayerBalanceXlm: 500, recordRelayerBalance: record })).toEqual([]);
    await collectAlerts({ db: quietDb, minRelayerXlm: 50, relayerBalanceXlm: 3.5, recordRelayerBalance: record });

    expect(hset.mock.calls).toEqual([[METRICS_KEY, RELAYER_BALANCE_FIELD, '500'], [METRICS_KEY, RELAYER_BALANCE_FIELD, '3.5']]);
  });

  it('a failure to record does not stop the alerts', async () => {
    const alerts = await collectAlerts({ db: quietDb, minRelayerXlm: 50, relayerBalanceXlm: 3, recordRelayerBalance: async () => { throw new Error('redis down'); } });
    expect(alerts[0]).toContain('Relayer balance low');
  });

  it('nothing is recorded when the balance could not be read', async () => {
    const record = vi.fn(async () => {});
    await collectAlerts({ db: quietDb, minRelayerXlm: 50, recordRelayerBalance: record });
    expect(record).not.toHaveBeenCalled();
  });
});

const USDC = 'CUSDC';
const ISSUER = 'GISSUER';
const horizon = (status: number, body: unknown = {}) =>
  vi.fn(async (_url: string) => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const native = { asset_type: 'native', balance: '100' };

describe('trustline check (#315)', () => {
  it('passes a wallet with a USDC trustline from the configured issuer', async () => {
    const fetchImpl = horizon(200, { balances: [native, { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER, balance: '0' }] });
    const check = trustlineCheck({ horizonUrl: 'https://horizon.test/', usdcToken: USDC, usdcIssuer: ISSUER, fetchImpl });
    expect(await check('GWINNER', USDC)).toBeNull();
    expect(vi.mocked(fetchImpl).mock.calls[0]![0]).toBe('https://horizon.test/accounts/GWINNER');
  });

  it('reports a missing trustline, or one to another issuer', async () => {
    expect(await trustlineCheck({ horizonUrl: 'https://h', usdcToken: USDC, fetchImpl: horizon(200, { balances: [native] }) })('G', USDC)).toBe(NO_TRUSTLINE_REASON);
    const other = horizon(200, { balances: [native, { asset_code: 'USDC', asset_issuer: 'GOTHER', balance: '1' }] });
    expect(await trustlineCheck({ horizonUrl: 'https://h', usdcToken: USDC, usdcIssuer: ISSUER, fetchImpl: other })('G', USDC)).toBe(NO_TRUSTLINE_REASON);
  });

  it('reports an account that does not exist on the network', async () => {
    expect(await trustlineCheck({ horizonUrl: 'https://h', usdcToken: USDC, fetchImpl: horizon(404) })('G', USDC)).toBe(NO_ACCOUNT_REASON);
  });

  it('throws on a Horizon outage, so the payout retries instead of being parked', async () => {
    await expect(trustlineCheck({ horizonUrl: 'https://h', usdcToken: USDC, fetchImpl: horizon(503) })('G', USDC)).rejects.toThrow(/503/);
  });

  it('does not check XLM payouts', async () => {
    const fetchImpl = horizon(200);
    expect(await trustlineCheck({ horizonUrl: 'https://h', usdcToken: USDC, fetchImpl })('G', 'CXLM')).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

/** One payout row, updated in place, as relayRelease reads and writes it. */
function payoutDeps(walletCanReceive: PayoutDeps['walletCanReceive']) {
  const row = { id: 'p1', bountyId: 1n, prNumber: 3, status: 'QUEUED', winnerAddress: 'GWINNER', attempts: 0, txHash: null as string | null, lastError: null as string | null };
  const notes: string[] = [];
  const chain: ChainBounty = { status: 'Open', relayerAllowed: true, maintainer: 'GMAINT', token: USDC };
  const db = {
    payout: {
      findUnique: async () => row,
      findUniqueOrThrow: async () => row,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        for (const [k, v] of Object.entries(data)) if (typeof v !== 'object' || v === null) (row as Record<string, unknown>)[k] = v;
        return row;
      },
    },
  };
  const d: PayoutDeps = {
    db: db as never, webUrl: 'https://app.test',
    chain: { getBounty: async () => chain },
    notifier: { notify: async (_b, _p, m) => void notes.push(m) },
    ...(walletCanReceive ? { walletCanReceive } : {}),
  };
  const submitted: string[] = [];
  const r: RelayerPort = { submitRelease: async (_id, w) => (submitted.push(w), 'HASH'), waitForTx: async () => 'SUCCESS' };
  return { d, r, row, notes, submitted };
}

describe('release to a wallet without a trustline (#315)', () => {
  it('moves the payout to PENDING_WALLET with the reason and submits nothing', async () => {
    const { d, r, row, notes, submitted } = payoutDeps(async () => NO_TRUSTLINE_REASON);
    expect(await relayRelease(d, r, 1n)).toBe('PENDING_WALLET');
    expect(row).toMatchObject({ status: 'PENDING_WALLET', lastError: NO_TRUSTLINE_REASON });
    expect(submitted).toEqual([]);
    expect(notes[0]).toContain('no USDC trustline');
    expect(notes[0]).toContain('https://app.test/me');
  });

  it('submits when the wallet can hold the token', async () => {
    const { d, r, submitted } = payoutDeps(async () => null);
    expect(await relayRelease(d, r, 1n)).toBe('CONFIRMED');
    expect(submitted).toEqual(['GWINNER']);
  });

  it('a failing check is a transient error: the payout stays QUEUED and nothing is submitted', async () => {
    const { d, r, row, submitted } = payoutDeps(async () => { throw new Error('Horizon returned 503'); });
    await expect(relayRelease(d, r, 1n)).rejects.toThrow('503');
    expect(row.status).toBe('QUEUED');
    expect(submitted).toEqual([]);
  });
});

/** A contract whose config can be changed between worker starts. */
function contract(over: { minSecs?: bigint; maxSecs?: bigint; usdc?: [bigint, bigint] | null; failConfig?: boolean } = {}) {
  const reader: ContractLimitsReader = {
    getConfig: async () => {
      if (over.failConfig) throw new Error('rpc down');
      return { min_duration_secs: over.minSecs ?? 86_400n, max_duration_secs: over.maxSecs ?? 90n * 86_400n };
    },
    getTokenLimits: async (token) => {
      if (token === 'CUSDC') return over.usdc === null ? null : { min_amount: over.usdc?.[0] ?? 10_000_000n, max_amount: over.usdc?.[1] ?? 5_000_000_000n };
      return { min_amount: 1_000_000n, max_amount: 9_000_000_000n };
    },
  };
  return reader;
}
const addresses = { USDC: 'CUSDC', XLM: 'CXLM' };

describe('command limits come from the contract (#316)', () => {
  it('reads per-token limits and the duration bounds', async () => {
    expect(await loadCommandLimits(contract(), addresses)).toEqual({
      minDays: 1, maxDays: 90,
      tokens: { USDC: { address: 'CUSDC', min: 10_000_000n, max: 5_000_000_000n }, XLM: { address: 'CXLM', min: 1_000_000n, max: 9_000_000_000n } },
    });
  });

  it('reflects a change in the contract config', async () => {
    const limits = await loadCommandLimits(contract({ minSecs: 3n * 86_400n, maxSecs: 30n * 86_400n, usdc: [50_000_000n, 1_000_000_000n] }), addresses);
    expect(limits.minDays).toBe(3);
    expect(limits.maxDays).toBe(30);
    expect(limits.tokens.USDC).toEqual({ address: 'CUSDC', min: 50_000_000n, max: 1_000_000_000n });
  });

  it('rounds partial days inwards so every accepted duration is valid on chain', async () => {
    const limits = await loadCommandLimits(contract({ minSecs: 3_600n, maxSecs: 45n * 86_400n + 3_600n }), addresses);
    expect(limits).toMatchObject({ minDays: 1, maxDays: 45 });
  });

  it('fails fast when the config or a token cannot be read', async () => {
    await expect(loadCommandLimits(contract({ failConfig: true }), addresses)).rejects.toThrow(/cannot read get_config.*rpc down/);
    await expect(loadCommandLimits(contract({ usdc: null }), addresses)).rejects.toThrow(/does not allow USDC/);
    await expect(loadCommandLimits(contract(), { USDC: '', XLM: 'CXLM' })).rejects.toThrow(/TOKEN_USDC_CONTRACT_ID is not set/);
    await expect(loadCommandLimits(contract({ minSecs: 2n * 86_400n, maxSecs: 86_400n }), addresses)).rejects.toThrow(/duration bounds/);
  });
});
