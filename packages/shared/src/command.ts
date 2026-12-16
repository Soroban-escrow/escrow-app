import { toBaseUnits } from './amounts.js';
import { DEFAULT_DAYS } from './command-help.js';

export type Command =
  | { kind: 'fund'; amount: bigint; token: 'USDC' | 'XLM'; days: number }
  | { kind: 'dispute'; reason: string }
  | { kind: 'review' }
  | { kind: 'help' }
  | { kind: 'error'; message: string };

// DEFAULT_DAYS lives with the command metadata (which the web app imports on
// its own); it is re-exported here so existing imports keep working.
export { DEFAULT_DAYS };

/**
 * Returns the first non-blank line outside Markdown blockquotes (`> ...`) and
 * fenced code blocks (`` ``` `` or `~~~`), or `null` if none exists.
 */
function firstCommandCandidateLine(body: string): string | null {
  let fenceChar: '`' | '~' | null = null;
  let fenceLen = 0;

  for (const rawLine of body.split(/\r?\n/)) {
    const trimmed = rawLine.trim();

    if (fenceChar !== null) {
      const closeMatch = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`).exec(trimmed);
      if (closeMatch) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    const openMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (openMatch) {
      fenceChar = openMatch[1]![0] as '`' | '~';
      fenceLen = openMatch[1]!.length;
      continue;
    }

    if (trimmed === '' || trimmed.startsWith('>')) continue;
    return trimmed;
  }

  return null;
}

/**
 * Parses the first non-blank, non-quoted line outside fenced code blocks
 * (`` ``` `` / `~~~`) in an issue comment.
 *
 * Commands inside blockquotes (`> /bounty ...`) or fenced code blocks are
 * ignored so quoting or illustrating syntax never triggers the bot. Returns
 * `null` if the first candidate line is not a `/bounty` command.
 */
export function parseCommand(body: string): Command | null {
  const first = firstCommandCandidateLine(body);
  if (!first) return null;
  const parts = first.split(/\s+/);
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
  let token: 'USDC' | 'XLM' = 'USDC';
  let days = DEFAULT_DAYS;
  for (const p of rest.slice(1)) {
    const up = p.toUpperCase();
    const d = /^(\d{1,3})D$/.exec(up);
    if (up === 'USDC' || up === 'XLM') token = up;
    else if (d) days = Number(d[1]);
    else return { kind: 'error', message: `Unrecognised "${p}". Usage: /bounty <amount> [USDC|XLM] [<days>d]` };
  }
  if (days < 1) return { kind: 'error', message: 'Duration must be at least 1 day.' };
  return { kind: 'fund', amount, token, days };
}
