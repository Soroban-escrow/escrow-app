// Mirrors contracts/bounty_escrow/src/fees.rs exactly.
export const BPS = 10_000n;
export const MAX_FEE_BPS = 1_000;
export const I128_MAX = (1n << 127n) - 1n;

function mulDiv(amount: bigint, bps: number | bigint): bigint {
  const b = BigInt(bps);
  if (amount < 0n || b < 0n) throw new Error('negative amount or bps');
  const p = amount * b;
  if (p > I128_MAX) throw new Error('overflow');
  return p / BPS;
}
export const fee = (amount: bigint, bps: number) => mulDiv(amount, bps);
export const net = (amount: bigint, bps: number) => amount - fee(amount, bps);
export const portion = (amount: bigint, winnerBps: number) => mulDiv(amount, winnerBps);

/**
 * Distributes an amount among winners according to their shares, applying the
 * dust rule: the first winner takes all remainder after fractional distribution
 * (matches contract's release_split behaviour).
 */
export function splitPayouts(amount: bigint, feeBps: number, shares: number[]): bigint[] {
  if (shares.length === 0) return [];
  if (amount <= 0n) return shares.map(() => 0n);

  const totalShares = shares.reduce((a, b) => a + b, 0);
  if (totalShares === 0) return shares.map(() => 0n);

  const result: bigint[] = [];
  let distributed = 0n;

  for (let i = 0; i < shares.length; i += 1) {
    const share = shares[i]!;
    const isFirst = i === 0;

    if (isFirst) {
      const remaining = amount - distributed;
      result.push(remaining);
    } else {
      const payout = mulDiv(amount, Math.round((share / totalShares) * 10_000));
      result.push(payout);
      distributed += payout;
    }
  }

  return result;
}
