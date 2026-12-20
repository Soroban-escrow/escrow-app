import type { ReactNode } from 'react';
import { explorerTx, money, refundWindow, type TokenInfo } from '../../lib/api';

export interface Funded {
  id: string; issueTitle: string; amount: string; token: string; status: string;
  deadline: string; winnerAddress?: string | null;
  payouts?: { winnerAddress: string | null }[];
}
export interface Earning { id: string; status: string; prNumber: number; txHash: string | null; lastError?: string | null; bounty: { issueTitle: string; amount: string; token: string; feeBps: number } }

/** A list on the Account page: still loading, loaded (possibly empty), or failed to load. */
export type ListState<T> = { kind: 'loading' } | { kind: 'ok'; items: T[]; nextCursor: string | null } | { kind: 'error' };

/** Fetches a JSON list with pagination. A failed request, an error status or a body that is not an object with items is a failure. */
export async function loadList<T>(url: string, fetchImpl: typeof fetch = (input, init) => fetch(input, init)): Promise<ListState<T>> {
  try {
    const r = await fetchImpl(url);
    if (!r.ok) return { kind: 'error' };
    const body: unknown = await r.json();
    if (typeof body === 'object' && body !== null && 'items' in body && Array.isArray((body as { items?: unknown }).items)) {
      return { kind: 'ok', items: (body as { items: T[] }).items, nextCursor: (body as { nextCursor?: string | null }).nextCursor ?? null };
    }
    return { kind: 'error' };
  } catch {
    return { kind: 'error' };
  }
}

/** Renders the loading, failed and empty states of a list; `children` renders the loaded items. */
export function ListSection<T>({ state, what, empty, onRetry, onLoadMore, children }: {
  state: ListState<T>;
  /** Lower-case name of the list for messages, e.g. "funded bounties". */
  what: string;
  empty: string;
  onRetry: () => void;
  onLoadMore?: () => void;
  children: (items: T[]) => ReactNode;
}) {
  if (state.kind === 'loading') return <p className="muted" aria-busy="true">Loading {what}…</p>;
  if (state.kind === 'error') {
    return (
      <div className="panel warn-panel">
        <p className="error" role="alert" style={{ marginTop: 0 }}>Could not load your {what}. The service may be unavailable.</p>
        <button type="button" className="ghost" onClick={onRetry}>Retry</button>
      </div>
    );
  }
  if (state.items.length === 0) return <p className="muted">{empty}</p>;
  return <>
    {children(state.items)}
    {state.nextCursor && onLoadMore && <button type="button" onClick={onLoadMore} style={{ marginTop: '1rem' }}>Load more</button>}
  </>;
}

export function FundedList({ state, tokens, busy, onRetry, onAction, onLoadMore }: {
  state: ListState<Funded>;
  tokens: TokenInfo[];
  busy: boolean;
  onRetry: () => void;
  onAction: (id: string, kind: 'release' | 'refund') => void;
  onLoadMore?: () => void;
}) {
  return (
    <ListSection state={state} what="funded bounties" empty="Nothing funded from this wallet yet." onRetry={onRetry} onLoadMore={onLoadMore}>
      {(items) => items.map((f) => (
        <div key={f.id} className="card">
          <div className="row"><a href={`/b/${f.id}`}>{f.issueTitle || `Bounty ${f.id}`}</a><span className="badge">{f.status}</span></div>
          <div className="row muted">
            <span className="amount">{money(f.amount, f.token, tokens)}</span>
            {f.status === 'OPEN' && <span>
              <button disabled={busy} onClick={() => onAction(f.id, 'release')}>Release</button>
              {' '}
              {refundWindow(f.deadline).open
                ? <button className="ghost" disabled={busy} onClick={() => onAction(f.id, 'refund')}>Refund</button>
                : <small>{refundWindow(f.deadline).label}</small>}
            </span>}
          </div>
        </div>
      ))}
    </ListSection>
  );
}

export function EarningsList({ state, tokens, onRetry, onLoadMore }: { state: ListState<Earning>; tokens: TokenInfo[]; onRetry: () => void; onLoadMore?: () => void }) {
  return (
    <ListSection state={state} what="contributor earnings" empty="No contributor payouts yet." onRetry={onRetry} onLoadMore={onLoadMore}>
      {(items) => items.map((e) => (
        <div className="card" key={e.id}>
          <div className="row"><span>{e.bounty.issueTitle || `PR #${e.prNumber}`}</span><span className="badge">{e.status}</span></div>
          <p className="muted amount">{money(e.bounty.amount, e.bounty.token, tokens)} · fee {(e.bounty.feeBps / 100).toFixed(2)}%</p>
          {/* #315: why a payout is waiting on the contributor's wallet (for example a missing USDC trustline) */}
          {e.status === 'PENDING_WALLET' && e.lastError && <p className="error" role="status">{e.lastError}</p>}
          {e.txHash && <a className="mono" href={explorerTx(e.txHash)} rel="noreferrer noopener">View payout transaction ↗</a>}
        </div>
      ))}
    </ListSection>
  );
}
