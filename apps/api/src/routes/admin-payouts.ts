import { z } from 'zod';

export const PAYOUT_STATUSES = ['FAILED', 'PENDING_WALLET', 'AWAITING_MAINTAINER', 'QUEUED', 'SUBMITTED', 'CONFIRMED'] as const;
export const payoutQuerySchema = z.object({ status: z.enum(PAYOUT_STATUSES).default('FAILED') });
