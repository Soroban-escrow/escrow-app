import type { TokenInfo } from '../../lib/api';

export type SectionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export async function fetchAdminSection<T>(
  path: string,
  sectionLabel: string,
  fetchImpl: typeof fetch = fetch
): Promise<SectionResult<T>> {
  try {
    const r = await fetchImpl(`/api${path}`);
    if (!r.ok) {
      return { ok: false, error: `Could not load ${sectionLabel} (HTTP ${r.status}).` };
    }
    return { ok: true, data: (await r.json()) as T };
  } catch {
    return { ok: false, error: `Could not load ${sectionLabel}. Please check your connection and retry.` };
  }
}

export async function loadAdminSections<D, P, S>(fetchImpl: typeof fetch = fetch): Promise<{
  disputes: SectionResult<D>;
  payouts: SectionResult<P>;
  status: SectionResult<S>;
  tokens: TokenInfo[];
}> {
  const [disputes, payouts, status, config] = await Promise.all([
    fetchAdminSection<D>('/admin/disputes', 'open disputes', fetchImpl),
    fetchAdminSection<P>('/admin/payouts?status=FAILED', 'failed payouts', fetchImpl),
    fetchAdminSection<S>('/admin/status', 'system status', fetchImpl),
    fetchImpl('/api/config').then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  return {
    disputes,
    payouts,
    status,
    tokens: (config?.tokens as TokenInfo[] | undefined) ?? [],
  };
}

export function SectionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <p className="error" role="alert">
      {message}{' '}
      <button type="button" onClick={onRetry}>Retry</button>
    </p>
  );
}
