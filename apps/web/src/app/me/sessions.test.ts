import { describe, expect, it, vi } from 'vitest';
import { signOutOtherSessions } from './sessions';

describe('signOutOtherSessions (#321)', () => {
  it('POSTs keepCurrent to /auth/logout-all with the CSRF and JSON headers', async () => {
    const f = vi.fn(async () => Response.json({ ok: true, signedOut: 2 }));
    expect(await signOutOtherSessions('tok123', f as unknown as typeof fetch)).toEqual({ ok: true, signedOut: 2 });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/auth/logout-all');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'content-type': 'application/json', 'x-csrf-token': 'tok123' });
    expect(init.credentials).toBe('same-origin');
    expect(JSON.parse(String(init.body))).toEqual({ keepCurrent: true });
  });

  it('reports a failed request without throwing', async () => {
    const f = vi.fn(async () => Response.json({ error: { code: 'csrf' } }, { status: 403 }));
    expect(await signOutOtherSessions('bad', f as unknown as typeof fetch)).toEqual({ ok: false, signedOut: 0 });
  });
});
