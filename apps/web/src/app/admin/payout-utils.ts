export const PAYOUT_TABS = ['FAILED', 'PENDING_WALLET', 'AWAITING_MAINTAINER'] as const;
export type PayoutTab = (typeof PAYOUT_TABS)[number];

export function ageLabel(since: string, now = Date.now()): string {
  const ms = now - new Date(since).getTime();
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export function payoutStatusUrl(status: PayoutTab): string {
  return `/admin/payouts?status=${encodeURIComponent(status)}`;
}
