export function isReviewStale(reviewHeadSha?: string | null, prHeadSha?: string | null): boolean {
  if (!reviewHeadSha || !prHeadSha) return false;
  return reviewHeadSha !== prHeadSha;
}

export function formatRelativeTime(iso: string, now = Date.now()): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

export function ReviewFreshness({
  createdAt,
  reviewHeadSha,
  prHeadSha,
  now,
}: {
  createdAt?: string | null;
  reviewHeadSha?: string | null;
  prHeadSha?: string | null;
  now?: number;
}) {
  const stale = isReviewStale(reviewHeadSha, prHeadSha);
  const rel = createdAt ? formatRelativeTime(createdAt, now) : '';
  if (!rel && !stale) return null;
  return (
    <span className="muted small">
      {rel && (
        <>
          {' · '}
          <time dateTime={createdAt ?? undefined} title={reviewHeadSha ? `Reviewed commit ${reviewHeadSha.slice(0, 7)}` : undefined}>
            reviewed {rel}
          </time>
        </>
      )}
      {stale && (
        <>
          {' '}
          <span className="badge stale" title={`Reviewed ${reviewHeadSha?.slice(0, 7)}, PR is now at ${prHeadSha?.slice(0, 7)}`}>
            stale
          </span>
        </>
      )}
    </span>
  );
}
