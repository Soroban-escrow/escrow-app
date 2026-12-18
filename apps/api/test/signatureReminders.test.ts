import { describe, expect, it } from 'vitest';
import { sendSignatureReminders } from '../src/ops/signatureReminders.js';

const DAY = 24 * 3600e3;
const T0 = Date.parse('2026-01-01T00:00:00Z');

function fakeDb(payouts: { id: string; bountyId: bigint; updatedAt: Date }[]) {
  const audit: { action: string; target: string; data: unknown }[] = [];
  return {
    audit,
    db: {
      payout: { findMany: async () => payouts.map((p) => ({ ...p, status: 'AWAITING_MAINTAINER' })) },
      auditLog: {
        findFirst: async ({ where }: { where: { action: string; target: string } }) =>
          audit.find((a) => a.action === where.action && a.target === where.target) ?? null,
        create: async ({ data }: { data: { action: string; target: string; data: unknown } }) => { audit.push(data); return data; },
      },
    } as never,
  };
}

describe('sendSignatureReminders (#88)', () => {
  const payout = [{ id: 'p1', bountyId: 7n, updatedAt: new Date(T0) }];

  it('sends nothing before two days have passed', async () => {
    const { db, audit } = fakeDb(payout);
    const comments: string[] = [];
    const sent = await sendSignatureReminders({ db, commenter: { comment: async (_id, b) => { comments.push(b); } }, webUrl: 'https://ex', now: () => new Date(T0 + 2 * DAY - 1) });
    expect(sent).toEqual([]);
    expect(comments).toEqual([]);
    expect(audit).toEqual([]);
  });

  it('sends the 2-day reminder once, linking to /b/:id, and records it in the audit log', async () => {
    const { db, audit } = fakeDb(payout);
    const comments: { id: bigint; body: string }[] = [];
    const commenter = { comment: async (id: bigint, body: string) => { comments.push({ id, body }); } };
    const at2 = () => new Date(T0 + 2 * DAY);
    expect(await sendSignatureReminders({ db, commenter, webUrl: 'https://ex', now: at2 })).toEqual(['reminder.signature_2d:p1']);
    expect(comments[0]!.body).toContain('https://ex/b/7');
    expect(audit.map((a) => a.action)).toEqual(['reminder.signature_2d']);
    // second pass on the same day: already sent
    expect(await sendSignatureReminders({ db, commenter, webUrl: 'https://ex', now: at2 })).toEqual([]);
    expect(comments).toHaveLength(1);
  });

  it('sends the 5-day reminder once after the 2-day one', async () => {
    const { db, audit } = fakeDb(payout);
    const commenter = { comment: async () => {} };
    await sendSignatureReminders({ db, commenter, webUrl: 'https://ex', now: () => new Date(T0 + 2 * DAY) });
    expect(await sendSignatureReminders({ db, commenter, webUrl: 'https://ex', now: () => new Date(T0 + 5 * DAY) })).toEqual(['reminder.signature_5d:p1']);
    expect(audit.map((a) => a.action)).toEqual(['reminder.signature_2d', 'reminder.signature_5d']);
  });

  it('leaves a failed comment unmarked so the next pass retries it', async () => {
    const { db, audit } = fakeDb(payout);
    let fail = true;
    const commenter = { comment: async () => { if (fail) throw new Error('404'); } };
    const logs: unknown[] = [];
    const now = () => new Date(T0 + 2 * DAY);
    expect(await sendSignatureReminders({ db, commenter, webUrl: 'https://ex', now, log: (m, x) => logs.push([m, x]) })).toEqual([]);
    expect(audit).toEqual([]);
    fail = false;
    expect(await sendSignatureReminders({ db, commenter, webUrl: 'https://ex', now })).toEqual(['reminder.signature_2d:p1']);
  });
});
