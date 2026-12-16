export type IntentLoadResult<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'not_found' }
  | { kind: 'error'; message: string };

export async function fetchIntent<T>(
  intentId: string,
  fetchImpl: typeof fetch = fetch
): Promise<IntentLoadResult<T>> {
  try {
    const r = await fetchImpl(`/api/intents/${encodeURIComponent(intentId)}`);
    if (r.ok) return { kind: 'ok', data: (await r.json()) as T };
    if (r.status === 404) return { kind: 'not_found' };
    return {
      kind: 'error',
      message: `Could not load this funding link (HTTP ${r.status}). Please try again.`,
    };
  } catch {
    return {
      kind: 'error',
      message: 'Could not reach the server to load this funding link. Check your connection and try again.',
    };
  }
}

export function IntentLoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <>
      <h1>Could not load funding link</h1>
      <p className="error" role="alert">{message}</p>
      <button type="button" onClick={onRetry}>Retry</button>
    </>
  );
}
