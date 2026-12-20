import { toBaseUnits } from './amounts.js';
import { DEFAULT_DAYS, MIN_DAYS, MAX_DAYS } from './command-help.js';

export type Command =
  | { kind: 'fund'; amount: bigint; token: 'USDC' | 'XLM'; days: number }
  | { kind: 'dispute'; reason: string }
  | { kind: 'review' }
  | { kind: 'status' }
  | { kind: 'help' }
  | { kind: 'error'; message: string };

// Command limits live with the command metadata (which the web app imports on
// its own); they are re-exported here so existing imports keep working.
export { DEFAULT_DAYS, MIN_DAYS, MAX_DAYS };

/** Maximum fractional digits accepted for bounty amounts (token decimals). */
export const MAX_AMOUNT_DECIMALS = 7;

/**
 * Picks the line a command is parsed from (#331). Lines inside fenced code
 * blocks and quote-style replies (`> /bounty ...`) never count: quoting
 * someone else's command or showing one in a fenced snippet must not trigger
 * a second bounty action.
 */
function firstCommandLine(body: string): string {
  let fenced = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    if (/^\s*>/.test(line)) continue; // quoted reply
    if (line.trim()) return line;
  }
  return '';
}

/**
 * Normalizes one user-typed amount (#330). Accepts 50, 12.5, .5 and 5.;
 * rejects exponent or signed forms; reports its own error when the fraction
 * exceeds the supported token decimals.
 */
function parseAmount(raw: string): { amount?: bigint; error?: string } {
  const t = raw.trim();
  const hasDigit = /\d/.test(t);
  const onlyDecimalChars = /^[\d.]+$/.test(t);
  if (!t || !hasDigit || !onlyDecimalChars || (t.match(/\./g) ?? []).length > 1) {
    return { error: `Invalid amount "${raw}". Accepted forms: 50, 12.5, .5 or 5.` };
  }
  const frac = t.includes('.') ? t.split('.')[1]! : '';
  if (frac.length > MAX_AMOUNT_DECIMALS) {
    return { error: `Too many decimals in "${raw}": at most ${MAX_AMOUNT_DECIMALS} are supported.` };
  }
  const normalized = t.startsWith('.') ? `0${t}` : t.endsWith('.') ? `${t}0` : t;
  try {
    return { amount: toBaseUnits(normalized) };
  } catch {
    return { error: `Invalid amount "${raw}". Accepted forms: 50, 12.5, .5 or 5.` };
  }
}

/** Parses the first command-bearing line of an issue comment. Returns null if it is not a /bounty command. */
export function parseCommand(body: string): Command | null {
  const first = firstCommandLine(body);
  const parts = first.trim().split(/\s+/);
  if ((parts[0] ?? '').toLowerCase() !== '/bounty') return null;
  const rest = parts.slice(1);
  const head = (rest[0] ?? '').toLowerCase();
  if (head === 'help' || rest.length === 0) return { kind: 'help' };
  if (head === 'review') return { kind: 'review' };
  if (head === 'status') {
    return rest.length === 1 ? { kind: 'status' } : { kind: 'error', message: '`/bounty status` takes no arguments.' };
  }
  if (head === 'dispute') {
    const reason = rest.slice(1).join(' ').trim();
    return reason ? { kind: 'dispute', reason } : { kind: 'error', message: 'Please give a reason: /bounty dispute <reason>' };
  }
  const parsedAmount = parseAmount(rest[0] ?? '');
  if (parsedAmount.error) return { kind: 'error', message: parsedAmount.error };
  const amount = parsedAmount.amount!;
  if (amount <= 0n) return { kind: 'error', message: 'Amount must be greater than zero.' };
  let token: 'USDC' | 'XLM' = 'USDC';
  let days = DEFAULT_DAYS;
  for (const p of rest.slice(1)) {
    const up = p.toUpperCase();
    const d = /^(\d{1,3})D$/.exec(up);
    if (up === 'USDC' || up === 'XLM') token = up;
    else if (d) days = Number(d[1]);
    else return { kind: 'error', message: `Unknown token "${p}". This deployment accepts USDC or XLM.` };
  }
  if (days < MIN_DAYS) return { kind: 'error', message: `Duration must be at least ${MIN_DAYS} day.` };
  if (days > MAX_DAYS) return { kind: 'error', message: `Duration cannot exceed ${MAX_DAYS} days.` };
  return { kind: 'fund', amount, token, days };
}
