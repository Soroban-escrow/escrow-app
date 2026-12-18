import { describe, expect, it } from 'vitest';
import { checkWalletBalances, minimumBalanceStroops } from './readiness.js';

const ISSUER = 'GREALUSDCISSUER';
const FAKE = 'GLOOKALIKEISSUER';
const xlm = (balance: string) => ({ asset_type: 'native', balance });
const usdc = (issuer: string, balance = '10.0000000') => ({
  asset_type: 'credit_alphanum4',
  asset_code: 'USDC',
  asset_issuer: issuer,
  balance,
});

describe('minimumBalanceStroops', () => {
  it('reserves 1 XLM for an empty account and 0.5 XLM per entry', () => {
    expect(minimumBalanceStroops({})).toBe(10_000_000n);
    expect(minimumBalanceStroops({ subentry_count: 1 })).toBe(15_000_000n);
  });

  it('counts sponsorship and never goes below the base reserve', () => {
    expect(minimumBalanceStroops({ subentry_count: 2, num_sponsoring: 1, num_sponsored: 1 })).toBe(20_000_000n);
    expect(minimumBalanceStroops({ num_sponsored: 5 })).toBe(10_000_000n);
  });
});

describe('checkWalletBalances', () => {
  it('rejects a USDC trustline from a look-alike issuer', () => {
    const r = checkWalletBalances({ balances: [xlm('5.0000000'), usdc(FAKE)], subentry_count: 1 }, 'USDC', {
      usdcIssuer: ISSUER,
    });
    expect(r.hasUsdcTrustline).toBe(false);
    expect(r.ready).toBe(false);
    expect(r.warnings.join(' ')).toContain(ISSUER);
  });

  it('accepts USDC from the expected issuer at exactly the reserve', () => {
    const r = checkWalletBalances({ balances: [xlm('1.5000000'), usdc(ISSUER)], subentry_count: 1 }, 'USDC', {
      usdcIssuer: ISSUER,
    });
    expect(r.ready).toBe(true);
    expect(r.warnings).toEqual([]);
  });

  it('treats XLM just under the reserve as not ready, without float rounding', () => {
    const r = checkWalletBalances({ balances: [xlm('1.4999999'), usdc(ISSUER)], subentry_count: 1 }, 'USDC', {
      usdcIssuer: ISSUER,
    });
    expect(r.hasXlm).toBe(false);
    expect(r.ready).toBe(false);
  });

  it('does not treat 0.5 XLM as ready for an account with no trustline', () => {
    const r = checkWalletBalances({ balances: [xlm('0.5000000')] }, 'XLM');
    expect(r.ready).toBe(false);
  });

  it('checks only XLM for XLM payouts, even without a USDC trustline', () => {
    const r = checkWalletBalances({ balances: [xlm('2.0000000')] }, 'XLM');
    expect(r.ready).toBe(true);
    expect(r.tokens).toEqual([{ token: 'XLM', ready: true, warnings: [] }]);
  });

  it('shows one readiness line per token for mixed payouts', () => {
    const r = checkWalletBalances({ balances: [xlm('5.0000000')] }, ['USDC', 'XLM']);
    expect(r.tokens.map((t) => t.token)).toEqual(['USDC', 'XLM']);
    expect(r.tokens[0]?.ready).toBe(false);
    expect(r.tokens[1]?.ready).toBe(true);
    expect(r.ready).toBe(false);
  });

  it('reports an unfunded account as not ready for every token', () => {
    const r = checkWalletBalances(null, ['XLM', 'USDC']);
    expect(r.funded).toBe(false);
    expect(r.ready).toBe(false);
    expect(r.tokens.every((t) => !t.ready)).toBe(true);
  });
});
