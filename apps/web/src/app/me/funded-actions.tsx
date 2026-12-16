import { refundWindow } from '../../lib/api';

export interface FundedBountySummary {
  id: string;
  status: string;
  deadline: string;
}

export type PendingActionKind = 'release' | 'refund';

export function FundedCardActions({
  bounty,
  busy,
  pendingAction,
  onAction,
  now,
}: {
  bounty: FundedBountySummary;
  busy: boolean;
  pendingAction?: PendingActionKind;
  onAction: (id: string, kind: PendingActionKind) => void;
  now?: number;
}) {
  if (bounty.status !== 'OPEN') return null;
  const disabled = busy || Boolean(pendingAction);
  const refund = refundWindow(bounty.deadline, undefined, now);
  return (
    <span>
      <button disabled={disabled} onClick={() => onAction(bounty.id, 'release')}>
        {pendingAction === 'release' ? 'Release pending…' : 'Release'}
      </button>
      {' '}
      {refund.open ? (
        <button className="ghost" disabled={disabled} onClick={() => onAction(bounty.id, 'refund')}>
          {pendingAction === 'refund' ? 'Refund pending…' : 'Refund'}
        </button>
      ) : (
        <small>{refund.label}</small>
      )}
    </span>
  );
}

export interface PollFundedOptions<T extends { id: string; status: string }> {
  bountyId: string;
  previousStatus?: string;
  onUpdate: (items: T[]) => void;
  fetchImpl?: typeof fetch;
  intervalMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Polls `/api/me/funded` until the target bounty's status changes or `timeoutMs` elapses.
 */
export async function pollFundedUntilStatusChanges<T extends { id: string; status: string }>({
  bountyId,
  previousStatus = 'OPEN',
  onUpdate,
  fetchImpl = fetch,
  intervalMs = 2500,
  timeoutMs = 60_000,
  signal,
}: PollFundedOptions<T>): Promise<{ changed: boolean; items?: T[] }> {
  const deadline = Date.now() + timeoutMs;

  while (!signal?.aborted) {
    try {
      const r = await fetchImpl('/api/me/funded', { signal });
      if (r.ok) {
        const items = (await r.json()) as T[];
        if (!signal?.aborted) {
          onUpdate(items);
          const current = items.find((item) => item.id === bountyId);
          if (!current || current.status !== previousStatus) {
            return { changed: true, items };
          }
        }
      }
    } catch {
      if (signal?.aborted) return { changed: false };
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) return { changed: false };
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.min(intervalMs, remaining));
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    });
  }

  return { changed: false };
}
