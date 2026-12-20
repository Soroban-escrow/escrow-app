import { PullRequestState } from '@prisma/client';
import type { Db } from '../db.js';
import { rankPrs, type Rankable } from './review.js';
import type { Review } from './schema.js';

const CI = new Set<Rankable['ci']>(['success', 'failure', 'pending', 'none']);

/** CI as the review saw it; reviews stored before #97 fall back to the ci_failing flag. */
function ciOf(review: { ciConclusion: string | null; flags: string[] }): Rankable['ci'] {
  if (review.ciConclusion && CI.has(review.ciConclusion as Rankable['ci'])) return review.ciConclusion as Rankable['ci'];
  return review.flags.includes('ci_failing') ? 'failure' : 'none';
}

/**
 * Ranks a bounty's open, reviewed PRs with `rankPrs` (verdict, score, CI, earliest submission), using
 * each PR's latest review for this bounty. Returns PR id → 1-based rank. Shared by the PR comment and
 * `GET /bounties/:id` so the two always agree (#97). Closed, merged and unreviewed PRs are unranked.
 */
export async function rankBountyPrs(db: Db, bountyId: bigint): Promise<Map<string, number>> {
  const prs = await db.pullRequest.findMany({
    where: { state: PullRequestState.OPEN, bounties: { some: { bountyId } } },
    include: { reviews: { where: { bountyId }, orderBy: { createdAt: 'desc' }, take: 1 } },
    orderBy: { id: 'asc' },
  });
  const rankables: Rankable[] = [];
  for (const p of prs) {
    const r = p.reviews[0];
    if (!r) continue;
    rankables.push({
      id: String(p.id),
      verdict: r.verdict as Review['verdict'],
      score: r.score,
      ci: ciOf(r),
      // unknown submission time (rows from before #97) sorts after every known one
      submittedAt: p.createdAt?.getTime() ?? Number.MAX_SAFE_INTEGER,
    });
  }
  return new Map(rankPrs(rankables).map((id, i) => [id, i + 1]));
}
