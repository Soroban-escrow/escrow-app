/** Formats the dispute status badge using the API-supplied review SLA instead of a hard-coded hour limit. */
export function formatDisputeBadge(status: string, overdue: boolean, reviewHours?: number | null): string {
  if (!overdue) return status;
  if (typeof reviewHours === 'number' && Number.isFinite(reviewHours) && reviewHours > 0) {
    return `${status} · over ${reviewHours} h`;
  }
  return `${status} · overdue`;
}
