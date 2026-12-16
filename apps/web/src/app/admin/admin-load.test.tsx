import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { loadAdminSections, SectionError } from './admin-load';

describe('admin section loading (#359)', () => {
  it('tracks an error for a failing disputes endpoint without masking it as an empty list', async () => {
    const fetchMock = vi.fn((url: string | URL | Request) => {
      const path = String(url);
      if (path === '/api/admin/disputes') {
        return Promise.resolve(new Response(null, { status: 503 }));
      }
      if (path === '/api/admin/payouts?status=FAILED') {
        return Promise.resolve(new Response(JSON.stringify([{ id: 'p1' }]), { status: 200 }));
      }
      if (path === '/api/admin/status') {
        return Promise.resolve(new Response(JSON.stringify({ indexerLedger: 123, failedPayouts: 1, waitingPayouts: 0, openDisputes: 2 }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ tokens: [] }), { status: 200 }));
    }) as unknown as typeof fetch;

    const result = await loadAdminSections(fetchMock);

    expect(result.disputes).toEqual({
      ok: false,
      error: 'Could not load open disputes (HTTP 503).',
    });
    expect(result.payouts).toEqual({ ok: true, data: [{ id: 'p1' }] });
    expect(result.status).toEqual({
      ok: true,
      data: { indexerLedger: 123, failedPayouts: 1, waitingPayouts: 0, openDisputes: 2 },
    });
  });

  it('tracks network failures per section independently', async () => {
    const fetchMock = vi.fn((url: string | URL | Request) => {
      const path = String(url);
      if (path === '/api/admin/payouts?status=FAILED') {
        return Promise.reject(new Error('network error'));
      }
      if (path === '/api/admin/disputes') {
        return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
      }
      if (path === '/api/admin/status') {
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ tokens: [] }), { status: 200 }));
    }) as unknown as typeof fetch;

    const result = await loadAdminSections(fetchMock);

    expect(result.disputes).toEqual({ ok: true, data: [] });
    expect(result.payouts.ok).toBe(false);
    expect(result.status).toEqual({ ok: false, error: 'Could not load system status (HTTP 500).' });
  });

  it('renders an alert with a Retry button for failed sections', () => {
    const html = renderToStaticMarkup(
      <SectionError message="Could not load open disputes (HTTP 503)." onRetry={() => {}} />
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('Could not load open disputes (HTTP 503).');
    expect(html).toContain('>Retry</button>');
  });
});
