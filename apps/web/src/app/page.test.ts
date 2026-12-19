import { describe, expect, it } from 'vitest';
import { hrefForPage } from './page';

describe('hrefForPage (#262)', () => {
  const base = { q: 'dark', status: 'open' };

  it('builds a next-page href with cursor and history', () => {
    const href = hrefForPage(base, 'cursor-abc', ['first']);
    expect(href).toContain('cursor=cursor-abc');
    expect(href).toContain('history=first');
    expect(href).toContain('q=dark');
  });

  it('omits cursor from params and clears history when going to first page', () => {
    const sp = { ...base, cursor: 'cursor-abc' };
    const href = hrefForPage(sp, null, []);
    expect(href).not.toContain('cursor=');
    expect(href).not.toContain('history=');
  });

  it('previous page restores the prior cursor from history', () => {
    const sp = { ...base, cursor: 'cursor-page2' };
    const href = hrefForPage(sp, 'cursor-page1', []);
    expect(href).toContain('cursor=cursor-page1');
  });

  it('caps history at 10 entries when building a next-page link', () => {
    const longHistory = Array.from({ length: 10 }, (_, i) => `cursor-${i}`);
    const href = hrefForPage(base, 'cursor-next', longHistory);
    const params = new URLSearchParams(href.slice(2));
    const history = params.get('history')!.split(',');
    expect(history.length).toBeLessThanOrEqual(10);
    expect(history).not.toContain('cursor-0');
  });

  it('strips cursor and history keys from the base params', () => {
    const sp = { ...base, cursor: 'old-cursor', history: 'first,cursor-1' };
    const href = hrefForPage(sp, 'cursor-next', ['first', 'cursor-1']);
    const params = new URLSearchParams(href.slice(2));
    expect(params.get('cursor')).toBe('cursor-next');
    expect(params.get('history')).toBe('first,cursor-1');
    // the old cursor from sp must not appear as a stale param
    expect(href.match(/cursor=/g)?.length).toBe(1);
  });
});
