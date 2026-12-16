import { describe, expect, it } from 'vitest';
import { formatDisputeBadge } from './dispute-badge';

describe('formatDisputeBadge (#360)', () => {
  it('uses the API-supplied review limit when a dispute is overdue', () => {
    expect(formatDisputeBadge('requested', true, 36)).toBe('requested · over 36 h');
    expect(formatDisputeBadge('requested', true, 48)).toBe('requested · over 48 h');
    expect(formatDisputeBadge('opened_onchain', true, 72)).toBe('opened_onchain · over 72 h');
  });

  it('omits the overdue suffix when the dispute is within the review window', () => {
    expect(formatDisputeBadge('requested', false, 48)).toBe('requested');
  });

  it('falls back cleanly when no review limit is supplied', () => {
    expect(formatDisputeBadge('requested', true, undefined)).toBe('requested · overdue');
    expect(formatDisputeBadge('requested', true, null)).toBe('requested · overdue');
  });
});
