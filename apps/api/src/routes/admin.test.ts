import { describe, expect, it } from 'vitest';
import { payoutQuerySchema } from './admin-payouts.js';

describe('admin payout filters (#281)', () => {
  it('defaults to FAILED', () => {
    expect(payoutQuerySchema.parse({})).toEqual({ status: 'FAILED' });
  });

  it('accepts supported payout statuses', () => {
    expect(payoutQuerySchema.parse({ status: 'FAILED' }).status).toBe('FAILED');
    expect(payoutQuerySchema.parse({ status: 'PENDING_WALLET' }).status).toBe('PENDING_WALLET');
    expect(payoutQuerySchema.parse({ status: 'AWAITING_MAINTAINER' }).status).toBe('AWAITING_MAINTAINER');
  });

  it('rejects unknown status', () => {
    expect(() => payoutQuerySchema.parse({ status: 'NOPE' })).toThrow();
  });
});
