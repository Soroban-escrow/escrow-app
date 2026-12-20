/**
 * PRs in the order the API ranked them (#97): ranked PRs by rank, then unranked ones (closed, merged
 * or not reviewed yet) by PR number. The page never re-ranks, so it always matches the PR comment.
 */
export function orderByRank<T extends { number: number; rank: number | null }>(prs: T[]): T[] {
  return [...prs].sort((x, y) => (x.rank ?? Infinity) - (y.rank ?? Infinity) || x.number - y.number);
}
