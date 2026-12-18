import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiGetResult, clearLastGood } from './api';
import { bountyMetadata, type BountyMetaFields } from './bounty-metadata';

afterEach(() => { vi.unstubAllGlobals(); clearLastGood(); });

const data = { issueTitle: 'Fix the parser', issueNumber: 7, repo: { fullName: 'o/r' }, amount: '10000000', token: 'C' };

describe('bountyMetadata (#361)', () => {
  it('keeps the not-found title for a real 404', () => {
    expect(bountyMetadata('1', { kind: 'not_found' }).title).toBe('Bounty not found · SkillEscrow');
  });

  it('uses a neutral, non-indexable title when the API is unavailable', () => {
    const m = bountyMetadata('1', { kind: 'unavailable' });
    expect(m.title).toBe('Bounty · SkillEscrow');
    expect(String(m.title)).not.toMatch(/not found/i);
    expect(m.robots).toEqual({ index: false, follow: false });
    expect(m.openGraph).toBeUndefined();
  });

  it('describes the bounty when it loads', () => {
    const m = bountyMetadata('1', { kind: 'ok', data });
    expect(m.title).toBe('Fix the parser · SkillEscrow');
    expect(m.robots).toBeUndefined();
    expect(m.openGraph).toMatchObject({ title: 'Fix the parser', images: ['/b/1/opengraph-image'] });
  });
});

describe('bounty metadata from the API (#361)', () => {
  const load = async (res: () => Promise<Response>) => {
    vi.stubGlobal('fetch', vi.fn(res));
    return bountyMetadata('9', await apiGetResult<BountyMetaFields>('/bounties/9', 'public'));
  };

  it('a 404 gives "Bounty not found"', async () => {
    expect((await load(async () => new Response('{}', { status: 404 }))).title).toBe('Bounty not found · SkillEscrow');
  });

  it('an outage (503 or network error) gives the neutral, non-indexable title', async () => {
    for (const res of [async () => new Response('{}', { status: 503 }), async () => { throw new TypeError('fetch failed'); }]) {
      const m = await load(res);
      expect(m.title).toBe('Bounty · SkillEscrow');
      expect(m.robots).toEqual({ index: false, follow: false });
    }
  });
});
