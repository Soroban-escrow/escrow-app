import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBountyMetadata } from './metadata';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('bounty page metadata (#361)', () => {
  it('returns a not-found title when the API responds with 404', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));

    const metadata = await buildBountyMetadata('missing-1');

    expect(metadata).toEqual({ title: 'Bounty not found · SkillEscrow' });
  });

  it('returns a neutral non-indexable metadata object when the API is unavailable (5xx)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));

    const metadata = await buildBountyMetadata('bounty-1');

    expect(metadata).toEqual({
      title: 'Bounty · SkillEscrow',
      robots: { index: false, follow: false },
    });
  });

  it('returns a neutral non-indexable metadata object when the fetch throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));

    const metadata = await buildBountyMetadata('bounty-2');

    expect(metadata).toEqual({
      title: 'Bounty · SkillEscrow',
      robots: { index: false, follow: false },
    });
  });

  it('returns full bounty metadata when the API succeeds', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            issueTitle: 'Fix metadata handling',
            issueNumber: 361,
            repo: { fullName: 'Soroban-escrow/escrow-app' },
            amount: '500000000',
            token: 'CUSD',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      )
    );

    const metadata = await buildBountyMetadata('bounty-361');

    expect(metadata.title).toBe('Fix metadata handling · SkillEscrow');
    expect(metadata.robots).toBeUndefined();
    expect(metadata.openGraph).toMatchObject({ title: 'Fix metadata handling' });
  });
});
