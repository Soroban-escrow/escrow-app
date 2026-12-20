import { describe, expect, it } from 'vitest';
import { orderByRank } from './rank';

describe('orderByRank (#97)', () => {
  it('follows the API rank instead of re-sorting by verdict and score', () => {
    // the API ranked #2 above #1 (e.g. on CI) even though #1 has the higher score
    const prs = [
      { number: 1, rank: 2, score: 90 },
      { number: 2, rank: 1, score: 80 },
    ];
    expect(orderByRank(prs).map((p) => p.number)).toEqual([2, 1]);
  });

  it('puts unranked PRs (closed, merged, unreviewed) last, by PR number', () => {
    const prs = [
      { number: 9, rank: null },
      { number: 4, rank: null },
      { number: 7, rank: 1 },
    ];
    expect(orderByRank(prs).map((p) => p.number)).toEqual([7, 4, 9]);
  });

  it('does not mutate its input', () => {
    const prs = [{ number: 2, rank: 2 }, { number: 1, rank: 1 }];
    orderByRank(prs);
    expect(prs.map((p) => p.number)).toEqual([2, 1]);
  });
});
