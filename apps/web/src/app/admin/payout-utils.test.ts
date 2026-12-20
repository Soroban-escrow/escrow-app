import { describe, expect, it } from 'vitest';
import { ageLabel, PAYOUT_TABS, payoutStatusUrl } from './payout-utils';

describe('admin payout filters (#281)', () => {
  it('exposes the waiting statuses used by the admin view', () => {
    expect(PAYOUT_TABS).toEqual(['FAILED', 'PENDING_WALLET', 'AWAITING_MAINTAINER']);
  });

  it('builds the status filter URL for each tab', () => {
    expect(payoutStatusUrl('FAILED')).toBe('/admin/payouts?status=FAILED');
    expect(payoutStatusUrl('PENDING_WALLET')).toBe('/admin/payouts?status=PENDING_WALLET');
    expect(payoutStatusUrl('AWAITING_MAINTAINER')).toBe('/admin/payouts?status=AWAITING_MAINTAINER');
  });

  it('formats payout age for operator display', () => {
    const now = Date.parse('2026-06-10T12:00:00Z');
    expect(ageLabel('2026-06-10T11:30:00Z', now)).toBe('30m');
    expect(ageLabel('2026-06-10T09:00:00Z', now)).toBe('3h');
    expect(ageLabel('2026-06-08T12:00:00Z', now)).toBe('2d');
  });
});
