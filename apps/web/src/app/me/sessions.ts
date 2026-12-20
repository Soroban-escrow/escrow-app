/** A row of GET /auth/sessions (#320, #321). `id` is the stored session id, not the cookie value. */
export interface SessionRow {
  id: string;
  createdAt: string;
  lastSeenAt?: string;
  expiresAt: string;
  ipPrefix: string;
  userAgent: string;
  current?: boolean;
}

/**
 * #321: ends every other session of this account through the existing /auth/logout-all endpoint.
 * keepCurrent leaves this browser signed in; the CSRF token is required, as on every mutation.
 */
export async function signOutOtherSessions(csrfToken: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; signedOut: number }> {
  const r = await fetchImpl('/api/auth/logout-all', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
    body: JSON.stringify({ keepCurrent: true }),
    credentials: 'same-origin',
  });
  if (!r.ok) return { ok: false, signedOut: 0 };
  const body = (await r.json().catch(() => ({}))) as { signedOut?: unknown };
  return { ok: true, signedOut: typeof body.signedOut === 'number' ? body.signedOut : 0 };
}
