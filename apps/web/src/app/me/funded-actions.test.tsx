import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FundedCardActions, pollFundedUntilStatusChanges } from './funded-actions';

describe('FundedCardActions (#357)', () => {
  const openBounty = {
    id: 'b1',
    status: 'OPEN',
    deadline: '2026-01-01T00:00:00Z',
  };
  const pastGrace = Date.parse('2026-01-10T00:00:00Z');

  it('disables both Release and Refund actions while a release transaction is pending', () => {
    const html = renderToStaticMarkup(
      <FundedCardActions
        bounty={openBounty}
        busy={false}
        pendingAction="release"
        onAction={() => {}}
        now={pastGrace}
      />
    );
    expect(html).toContain('disabled=""');
    expect(html).toContain('Release pending…');
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });

  it('enables both actions when idle and refund window is open', () => {
    const html = renderToStaticMarkup(
      <FundedCardActions
        bounty={openBounty}
        busy={false}
        onAction={() => {}}
        now={pastGrace}
      />
    );
    expect(html).not.toContain('disabled=""');
    expect(html).toContain('>Release</button>');
    expect(html).toContain('>Refund</button>');
  });
});

describe('pollFundedUntilStatusChanges (#357)', () => {
  it('polls /api/me/funded until the bounty status changes', async () => {
    let calls = 0;
    const fetchMock = vi.fn(() => {
      calls += 1;
      const status = calls >= 3 ? 'RELEASED' : 'OPEN';
      return Promise.resolve(
        new Response(JSON.stringify([{ id: 'b1', status }]), { status: 200 })
      );
    }) as unknown as typeof fetch;

    const updates: { id: string; status: string }[][] = [];
    const result = await pollFundedUntilStatusChanges({
      bountyId: 'b1',
      previousStatus: 'OPEN',
      onUpdate: (items) => updates.push(items),
      fetchImpl: fetchMock,
      intervalMs: 1,
      timeoutMs: 500,
    });

    expect(result.changed).toBe(true);
    expect(calls).toBe(3);
    expect(updates[updates.length - 1]?.[0]?.status).toBe('RELEASED');
  });

  it('stops polling when the timeout elapses without a status change', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify([{ id: 'b1', status: 'OPEN' }]), { status: 200 }))
    ) as unknown as typeof fetch;

    const result = await pollFundedUntilStatusChanges({
      bountyId: 'b1',
      previousStatus: 'OPEN',
      onUpdate: () => {},
      fetchImpl: fetchMock,
      intervalMs: 5,
      timeoutMs: 15,
    });

    expect(result.changed).toBe(false);
    expect(fetchMock).toHaveBeenCalled();
  });
});
