import type { Db } from '../db.js';
import type { IssueCommenter } from './reminders.js';

const DAY = 24 * 3600e3;

/** Days a payout may wait for a maintainer signature before each reminder is due (#88). */
export const SIGNATURE_REMINDER_DAYS = [2, 5] as const;

/**
 * Reminds the maintainer on the bounty's issue when a payout sits in AWAITING_MAINTAINER, at 2 days and at
 * 5 days. Each reminder is sent once per payout and recorded in the audit log. The wait is measured from the
 * payout's last update, which is when it entered AWAITING_MAINTAINER. A failed comment is logged and left
 * unmarked, so the next pass retries it.
 */
export async function sendSignatureReminders(d: {
  db: Pick<Db, 'payout' | 'auditLog'>;
  commenter: IssueCommenter;
  webUrl: string;
  now?: () => Date;
  log?: (msg: string, extra?: unknown) => void;
}): Promise<string[]> {
  const now = (d.now ?? (() => new Date()))().getTime();
  const log = d.log ?? ((msg: string, extra?: unknown) => console.error(msg, extra ?? ''));
  const waiting = await d.db.payout.findMany({ where: { status: 'AWAITING_MAINTAINER' }, orderBy: { id: 'asc' } });
  const sent: string[] = [];
  for (const p of waiting) {
    const days = (now - p.updatedAt.getTime()) / DAY;
    for (const due of SIGNATURE_REMINDER_DAYS) {
      if (days < due) continue;
      const action = `reminder.signature_${due}d`;
      const target = `payout:${p.id}`;
      if (await d.db.auditLog.findFirst({ where: { action, target } })) continue;
      const body = `A payout for this bounty has been waiting ${due} days for the maintainer's signature. Sign it at ${d.webUrl}/b/${p.bountyId}; otherwise it stays pending.`;
      try {
        await d.commenter.comment(p.bountyId, body);
        await d.db.auditLog.create({ data: { actor: 'system', action, target, data: { bountyId: String(p.bountyId), url: `${d.webUrl}/b/${p.bountyId}` } } });
        sent.push(`${action}:${p.id}`);
      } catch (e) {
        log('signature reminder failed for payout', { payoutId: p.id, action, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  return sent;
}
