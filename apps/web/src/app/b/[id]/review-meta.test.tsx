import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatRelativeTime, isReviewStale, ReviewFreshness } from './review-meta';

describe('AI review freshness and stale badge (#327)', () => {
  it('flags a review as stale when the PR headSha has moved past the reviewed headSha', () => {
    expect(isReviewStale('aaa1111', 'bbb2222')).toBe(true);
    expect(isReviewStale('aaa1111', 'aaa1111')).toBe(false);
    expect(isReviewStale(undefined, 'bbb2222')).toBe(false);
    expect(isReviewStale('aaa1111', undefined)).toBe(false);
  });

  it('formats relative review timestamps across seconds, minutes, hours, and days', () => {
    const now = Date.parse('2026-12-16T12:00:00Z');
    expect(formatRelativeTime('2026-12-16T11:59:30Z', now)).toBe('just now');
    expect(formatRelativeTime('2026-12-16T11:45:00Z', now)).toBe('15m ago');
    expect(formatRelativeTime('2026-12-16T09:00:00Z', now)).toBe('3h ago');
    expect(formatRelativeTime('2026-12-14T12:00:00Z', now)).toBe('2d ago');
  });

  it('renders relative time without a stale badge when headSha matches', () => {
    const now = Date.parse('2026-12-16T12:00:00Z');
    const html = renderToStaticMarkup(
      <ReviewFreshness
        createdAt="2026-12-16T10:00:00Z"
        reviewHeadSha="abcdef1234567"
        prHeadSha="abcdef1234567"
        now={now}
      />
    );
    expect(html).toContain('reviewed 2h ago');
    expect(html).not.toContain('stale');
  });

  it('renders both relative time and a stale badge when the PR head has moved', () => {
    const now = Date.parse('2026-12-16T12:00:00Z');
    const html = renderToStaticMarkup(
      <ReviewFreshness
        createdAt="2026-12-16T11:30:00Z"
        reviewHeadSha="1111111aaaaaaa"
        prHeadSha="2222222bbbbbbb"
        now={now}
      />
    );
    expect(html).toContain('reviewed 30m ago');
    expect(html).toContain('class="badge stale"');
    expect(html).toContain('>stale</span>');
  });
});
