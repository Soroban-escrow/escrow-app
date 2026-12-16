import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { fetchIntent, IntentLoadError } from './intent-load';

describe('fetchIntent (#356)', () => {
  it('returns not_found for HTTP 404', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 })) as unknown as typeof fetch;

    const result = await fetchIntent('intent-404', fetchMock);

    expect(result).toEqual({ kind: 'not_found' });
  });

  it('returns an error (not not_found) for HTTP 500', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 500 })) as unknown as typeof fetch;

    const result = await fetchIntent('intent-500', fetchMock);

    expect(result).toEqual({
      kind: 'error',
      message: 'Could not load this funding link (HTTP 500). Please try again.',
    });
  });

  it('returns an error (not not_found) when fetch rejects with a network error', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;

    const result = await fetchIntent('intent-net', fetchMock);

    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.message).toMatch(/check your connection/i);
    }
  });

  it('returns ok with parsed intent data on HTTP 200', async () => {
    const intent = { state: 'open', repo: 'org/repo', issueNumber: 1, token: 'CUSD', amount: '100', durationDays: 7, bountyId: null };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(intent), { status: 200 })) as unknown as typeof fetch;

    const result = await fetchIntent('intent-ok', fetchMock);

    expect(result).toEqual({ kind: 'ok', data: intent });
  });

  it('renders an alert with a Retry button for transient load failures', () => {
    const html = renderToStaticMarkup(
      <IntentLoadError message="Could not load this funding link (HTTP 500). Please try again." onRetry={() => {}} />
    );
    expect(html).toContain('Could not load funding link');
    expect(html).toContain('role="alert"');
    expect(html).toContain('>Retry</button>');
  });
});
