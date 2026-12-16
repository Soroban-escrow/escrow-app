import { toBaseUnits } from './amounts.js';
import { DEFAULT_DAYS } from './command-help.js';

export const SUPPORTED_TOKENS = ['USDC', 'XLM'] as const;

export type Command =
  | { kind: 'fund'; amount: bigint; token: 'USDC' | 'XLM'; days: number }
  | { kind: 'dispute'; reason: string }
  | { kind: 'review' }
  | { kind: 'help' }
  | { kind: 'error'; message: string };

// DEFAULT_DAYS lives with the command metadata (which the web app imports on
// its own); it is re-exported here so existing imports keep working.
export { DEFAULT_DAYS };

/** Parses the FIRST line of an issue comment. Returns null if it is not a /bounty command. */
export function parseCommand(body: string, supportedTokens: readonly string[] = SUPPORTED_TOKENS): Command | null {
  const first = body.replace(/^\s+/, '').split(/\r?\n/, 1)[0] ?? '';
  const parts = first.trim().split(/\s+/);
  if ((parts[0] ?? '').toLowerCase() !== '/bounty') return null;
  const rest = parts.slice(1);
  const head = (rest[0] ?? '').toLowerCase();
  if (head === 'help' || rest.length === 0) return { kind: 'help' };
  if (head === 'review') return { kind: 'review' };
  if (head === 'dispute') {
    const reason = rest.slice(1).join(' ').trim();
    return reason ? { kind: 'dispute', reason } : { kind: 'error', message: 'Please give a reason: /bounty dispute <reason>' };
  }
  let amount: bigint;
  try {
    amount = toBaseUnits(rest[0]!);
  } catch {
    return { kind: 'error', message: `Invalid amount "${rest[0]}".` };
  }
  if (amount <= 0n) return { kind: 'error', message: 'Amount must be greater than zero.' };
  const allowedList = (supportedTokens.length > 0 ? supportedTokens : SUPPORTED_TOKENS).map((t) => t.toUpperCase());
  const allowedSet = new Set(allowedList);
  let token: 'USDC' | 'XLM' = (allowedList[0] as 'USDC' | 'XLM') ?? 'USDC';
  let tokenSpecified = false;
  let days = DEFAULT_DAYS;
  for (const p of rest.slice(1)) {
    const up = p.toUpperCase();
    const d = /^(\d{1,3})D$/.exec(up);
    if (allowedSet.has(up)) {
      token = up as 'USDC' | 'XLM';
      tokenSpecified = true;
    } else if (d) {
      days = Number(d[1]);
    } else if (!tokenSpecified && /^[A-Z][A-Z0-9]{1,11}$/.test(up)) {
      return {
        kind: 'error',
        message: `Unsupported token "${p}". Supported tokens: ${allowedList.join(', ')}.`,
      };
    } else {
      return { kind: 'error', message: `Unrecognised "${p}". Usage: /bounty <amount> [${allowedList.join('|')}] [<days>d]` };
    }
  }
  if (days < 1) return { kind: 'error', message: 'Duration must be at least 1 day.' };
  return { kind: 'fund', amount, token, days };
}
