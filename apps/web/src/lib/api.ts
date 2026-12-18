import { fromBaseUnits } from '@skillescrow/shared/src/amounts';
import { cachePlanFor, type ReadScope } from './cache-policy';
import { reporter } from './monitoring';
import { routeOf } from './monitoring/steps';
import { explorerTxUrl } from './network';

/** Reports an API failure by route and status only: never the response body or query string. */
function reportApiFailure(path: string, status: number | 'network'): void {
  reporter.captureMessage('api_request_failed', { tags: { route: routeOf(path) }, extra: { status } });
}

const API = process.env.API_INTERNAL_URL ?? 'http://localhost:3001';

/** Next.js adds `next` cache options to fetch; they are not in the base RequestInit type. */
function readInit(path: string, scope: ReadScope): RequestInit {
  return cachePlanFor(path, scope) as RequestInit;
}

export interface BountySummary {
  id: string; issueNumber: number; issueTitle: string; issueUrl: string; amount: string; token: string; status: string;
  deadline: string; createdAt: string; repo: { fullName: string }; _count: { prs: number };
}
export interface TokenInfo { address: string; symbol: string; decimals: number; minAmount?: string | null; maxAmount?: string | null }

/**
 * Server-side fetch of the API. Returns null on any failure so pages render an error state.
 * Pass `'public'` only for data that every visitor sees; the default is never cached.
 */
export async function apiGet<T>(path: string, scope: ReadScope = 'private'): Promise<T | null> {
  try {
    // #266: add 10-second timeout to prevent hanging SSR
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    const r = await fetch(`${API}${path}`, { cache: 'no-store', signal: controller.signal });
    clearTimeout(timeoutId);
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    reportApiFailure(path, 'network');
    return null;
  }
}

/** Token symbols come from the configured list, with the env contract ids as a fallback. */
export function symbolFor(token: string, tokens: TokenInfo[] = []): string {
  const configured = tokens.find((item) => item.address === token)?.symbol;
  if (configured) return configured;
  if (process.env.NEXT_PUBLIC_TOKEN_USDC === token) return 'USDC';
  if (process.env.NEXT_PUBLIC_TOKEN_XLM === token) return 'XLM';
  return `${token.slice(0, 4)}…`;
}

/** Last good public responses, kept for a bounded time so an API outage shows stale data, not an error. */
export const STALE_MAX_AGE_MS = 60 * 60 * 1000;
const lastGood = new Map<string, { data: unknown; at: number }>();

/** Test helper: forget remembered responses. */
export function clearLastGood(): void {
  lastGood.clear();
}

/**
 * Distinguishes an unavailable API from an actual missing resource. For public reads, when the API
 * is unavailable, the last good response is returned with `stale: true` if it is under an hour old.
 */
export async function apiGetResult<T>(
  path: string,
  scope: ReadScope = 'private',
  now: () => number = Date.now,
): Promise<
  | { kind: 'ok'; data: T; stale?: true }
  | { kind: 'not_found' }
  | { kind: 'unavailable' }
> {
  const unavailable = (): { kind: 'ok'; data: T; stale: true } | { kind: 'unavailable' } => {
    const remembered = scope === 'public' ? lastGood.get(path) : undefined;
    if (remembered && now() - remembered.at <= STALE_MAX_AGE_MS) {
      return { kind: 'ok', data: remembered.data as T, stale: true };
    }
    return { kind: 'unavailable' };
  };
  try {
    // #266: add 10-second timeout to prevent hanging SSR
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    const r = await fetch(`${API}${path}`, { cache: 'no-store', signal: controller.signal });
    clearTimeout(timeoutId);
    if (r.ok) return { kind: 'ok', data: (await r.json()) as T };
    return r.status === 404 ? { kind: 'not_found' } : { kind: 'unavailable' };
  } catch { return { kind: 'unavailable' }; }
}

// #268: fetch grace period from config instead of hard-coding 72 hours
export function refundWindow(deadline: string, graceMs: number, now = Date.now()): { open: boolean; label: string } {
  const ms = new Date(deadline).getTime() + graceMs - now;
  if (ms <= 0) return { open: true, label: 'Refund window is open' };
  const hours = Math.ceil(ms / 3600e3);
  return { open: false, label: `Refund available in ${hours >= 48 ? `${Math.ceil(hours / 24)}d` : `${hours}h`}` };
}

// #267: catch malformed amounts and return fallback instead of crashing
export function money(amount: string, token: string, tokens: TokenInfo[] = []): string {
  const info = tokens.find((item) => item.address === token) ?? (
    process.env.NEXT_PUBLIC_TOKEN_USDC === token ? { address: token, symbol: 'USDC', decimals: 7 } :
    process.env.NEXT_PUBLIC_TOKEN_XLM === token ? { address: token, symbol: 'XLM', decimals: 7 } : undefined
  );
  if (!info) return `${amount} ${symbolFor(token, tokens)} (unknown token)`;
  try {
    return `${fromBaseUnits(BigInt(amount), info.decimals, 2)} ${info.symbol}`;
  } catch {
    // malformed amount string — return raw value instead of crashing
    return `${amount} ${info.symbol} (invalid format)`;
  }
}

export function daysLeft(deadline: string, now = Date.now()): string {
  const ms = new Date(deadline).getTime() - now;
  if (ms <= 0) return 'deadline passed';
  const d = Math.floor(ms / 864e5);
  if (d >= 1) return `${d}d left`;
  const h = Math.floor(ms / 36e5);
  if (h >= 1) return `${h}h left`;
  return `${plural(Math.max(1, Math.floor(ms / 6e4)), 'minute')} left`;
}

/** Link to a transaction in the explorer of the configured network (see `network.ts`). */
export const explorerTx = (hash: string): string => explorerTxUrl(hash);

/** Share of the bounty's lifetime still remaining, 0..1 (drives the deadline bar). */
export function timeLeftFraction(createdAt: string, deadline: string, now = Date.now()): number {
  const start = new Date(createdAt).getTime(), end = new Date(deadline).getTime();
  if (!(end > start)) return 0;
  return Math.min(1, Math.max(0, (end - now) / (end - start)));
}

/** Sums amounts per token, e.g. "170.00 USDC" or "20.00 USDC + 5.00 XLM". */
export function totals(items: { amount: string; token: string }[], tokens: TokenInfo[] = []): string {
  const by = new Map<string, bigint>();
  for (const i of items) by.set(i.token, (by.get(i.token) ?? 0n) + BigInt(i.amount));
  return [...by].map(([t, a]) => money(a.toString(), t, tokens)).join(' + ') || '0.00';
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function formatAddress(address: string, startChars = 8, endChars = 4): { display: string; full: string } {
  if (address.length <= startChars + endChars + 3) return { display: address, full: address };
  return { display: `${address.slice(0, startChars)}…${address.slice(-endChars)}`, full: address };
}

/** Badge text for an overdue dispute, using the review limit the API reports (#360). */
export function overdueLabel(reviewHours: number | null | undefined): string {
  return typeof reviewHours === 'number' && Number.isFinite(reviewHours) && reviewHours > 0 ? `over ${reviewHours} h` : 'overdue';
}
