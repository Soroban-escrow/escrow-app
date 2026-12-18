import { PullRequestState } from '@prisma/client';
import type { Db } from '../db.js';
import type { PullFile } from '../github/client.js';
import { buildDiff, PROMPT_VERSION } from './input.js';
import { diffHash, rankPrs, renderReview, reviewPr, type ModelPort, type Rankable } from './review.js';
import type { Review } from './schema.js';

/** The slice of the GitHub client the pipeline uses (tests pass a fake). */
export interface ReviewGithub {
  getIssue(i: bigint, repo: string, issue: number): Promise<{ title: string; body: string | null }>;
  getPull(i: bigint, repo: string, pr: number): Promise<{ title: string; body: string | null; draft: boolean; state: string; head: { sha: string }; created_at: string }>;
  getPullFiles(i: bigint, repo: string, pr: number): Promise<PullFile[]>;
  getCiConclusion(i: bigint, repo: string, sha: string): Promise<'success' | 'failure' | 'pending' | 'none'>;
  getReadmeExcerpt(i: bigint, repo: string): Promise<string>;
  postComment(i: bigint, repo: string, issue: number, body: string): Promise<bigint>;
  updateComment(i: bigint, repo: string, id: bigint, body: string): Promise<void>;
}

export interface ReviewDeps {
  db: Db;
  gh: ReviewGithub;
  model: ModelPort;
  modelName: string;
  maxPerPrPerDay?: number;
  maxPerRepoPerDay?: number;
  maxTokensPerDay?: number;
  now?: () => Date;
  log?: (msg: string, extra?: unknown) => void;
}

export type ReviewOutcome = 'reviewed' | 'cached' | 'draft' | 'closed' | 'rate_limited' | 'no_bounty' | 'no_pr';
const DAY = 86_400_000;

/**
 * Defense in depth on top of the prompt: a review that reports an injection attempt can never
 * stand as "likely meets", whatever the model said. (It is advisory either way; it never moves money.)
 */
export function sanitizeReview(r: Review, extraFlags: Review['flags'] = []): Review {
  const flags = [...new Set([...r.flags, ...extraFlags])];
  const injected = flags.includes('injection_attempt');
  return { ...r, flags, verdict: injected && r.verdict === 'likely_meets' ? 'needs_human' : r.verdict, score: injected ? Math.min(r.score, 40) : r.score };
}

/** Reviews one PR against its bounty and posts or edits the single review comment. */
export async function runPrReview(d: ReviewDeps, prId: bigint, opts: { force?: boolean } = {}): Promise<ReviewOutcome> {
  const now = (d.now ?? (() => new Date()))();
  const pr = await d.db.pullRequest.findUnique({ where: { id: prId }, include: { bounties: { include: { bounty: { include: { repo: true } } } } } });
  if (!pr) return 'no_pr';
  // A PR may close several issues. Review each linked open bounty separately;
  // their acceptance criteria are independent even when the diff is shared.
  const links = pr.bounties.filter((l) => l.bounty.status === 'OPEN' || l.bounty.status === 'DISPUTED');
  if (links.length === 0) return 'no_bounty';
  const firstBounty = links[0]!.bounty;
  const installation = firstBounty.repo.installationId, repo = firstBounty.repo.fullName;

  const live = await d.gh.getPull(installation, repo, pr.number);
  if (live.state !== 'open') return 'closed';
  if (live.draft) return 'draft';
  const sha = live.head.sha;

  const cached = await d.db.aiReview.findMany({ where: { prId, headSha: sha, bountyId: { in: links.map((l) => l.bounty.id) } }, select: { bountyId: true, promptVersion: true } });
  if (!opts.force && cached.length === links.length && cached.every((r) => r.bountyId !== null && r.promptVersion === PROMPT_VERSION)) return 'cached';

  // cost control: caps per PR and per repository per day
  const since = new Date(now.getTime() - DAY);
  const perPr = await d.db.aiReview.count({ where: { prId, createdAt: { gte: since } } });
  const perRepo = await d.db.aiReview.count({ where: { createdAt: { gte: since }, pr: { bounties: { some: { bounty: { repoId: firstBounty.repoId } } } } } });
  if (perPr >= (d.maxPerPrPerDay ?? 5) || perRepo >= (d.maxPerRepoPerDay ?? 50)) { d.log?.('review skipped: daily cap', { pr: String(prId) }); return 'rate_limited'; }
  const tokenRows = await d.db.aiReview.aggregate({
    where: { createdAt: { gte: since } },
    _sum: { inputTokens: true, outputTokens: true },
  });
  const usedTokens = (tokenRows._sum.inputTokens ?? 0) + (tokenRows._sum.outputTokens ?? 0);
  if (usedTokens >= (d.maxTokensPerDay ?? 250_000)) {
    d.log?.('review skipped: daily token budget', { pr: String(prId), usedTokens, limit: d.maxTokensPerDay ?? 250_000 });
    return 'rate_limited';
  }

  const [issue, files, ci, readme] = await Promise.all([
    d.gh.getIssue(installation, repo, firstBounty.issueNumber),
    d.gh.getPullFiles(installation, repo, pr.number),
    d.gh.getCiConclusion(installation, repo, sha).catch(() => 'none' as const),
    d.gh.getReadmeExcerpt(installation, repo).catch(() => ''),
  ]);
  const patchFiles = files.map((f) => ({ path: f.filename, additions: f.additions, deletions: f.deletions, ...(f.patch !== undefined ? { patch: f.patch } : {}) }));

  // #324: compute what the prompt builder will actually show, so the review
  // row and the posted comment both record any exclusion or truncation.
  const diffPlan = buildDiff(patchFiles);
  // Signals computed by code, not by the model.
  const hash = diffHash(patchFiles);
  const extra: Review['flags'] = [];
  if (diffPlan.truncated) extra.push('diff_truncated');
  if (diffPlan.excluded.length > 0) extra.push('diff_partial');
  if (patchFiles.length > 0) {
    const dup = await d.db.pullRequest.findFirst({ where: { id: { not: prId }, diffHash: hash, bounties: { some: { bountyId: firstBounty.id } } } });
    if (dup) extra.push('possible_duplicate');
  }
  if (ci === 'failure') extra.push('ci_failing');

  const previous = await d.db.aiReview.findFirst({ where: { prId, commentId: { not: null } }, orderBy: { createdAt: 'desc' } });
  const results: Array<{ bounty: typeof firstBounty; review: Review; saved: { id: string; commentId: bigint | null } }> = [];
  for (const link of links) {
    const bounty = link.bounty;
    const out = await reviewPr(d.model, { issueTitle: issue.title, issueBody: issue.body ?? '', criteria: bounty.criteria, prTitle: live.title, prBody: live.body ?? '', files: patchFiles, ciConclusion: ci, readmeExcerpt: readme });
    const review = sanitizeReview(out.review, extra);
    const saved = await d.db.aiReview.upsert({
      where: { prId_headSha_bountyId: { prId, headSha: sha, bountyId: bounty.id } },
      create: { prId, bountyId: bounty.id, headSha: sha, model: d.modelName, promptVersion: PROMPT_VERSION, verdict: review.verdict, score: review.score, result: review as never, flags: review.flags, inputTokens: out.inputTokens, outputTokens: out.outputTokens, diffTruncated: diffPlan.truncated, diffExcluded: diffPlan.excluded, commentId: previous?.commentId ?? null },
      update: { model: d.modelName, promptVersion: PROMPT_VERSION, verdict: review.verdict, score: review.score, result: review as never, flags: review.flags, inputTokens: out.inputTokens, outputTokens: out.outputTokens, diffTruncated: diffPlan.truncated, diffExcluded: diffPlan.excluded },
      select: { id: true, commentId: true },
    });
    results.push({ bounty, review, saved });
  }
  await d.db.pullRequest.update({ where: { id: prId }, data: { diffHash: hash, headSha: sha } });

  const sections = await Promise.all(results.map(async ({ bounty, review, saved }) => {
    const siblings = await d.db.pullRequest.findMany({ where: { state: PullRequestState.OPEN, bounties: { some: { bountyId: bounty.id } } }, include: { reviews: { where: { bountyId: bounty.id }, orderBy: { createdAt: 'desc' }, take: 1 } } });
    const rankables: Rankable[] = siblings.filter((p) => p.reviews[0]).map((p) => ({ id: String(p.id), verdict: p.reviews[0]!.verdict as Review['verdict'], score: p.reviews[0]!.score, ci: p.id === prId ? ci : 'none', submittedAt: new Date(live.created_at).getTime() }));
    const order = rankPrs(rankables);
    const shownCount = patchFiles.filter((f) => !diffPlan.excluded.includes(f.path)).length;
    return `### Bounty #${bounty.issueNumber}\n\n${renderReview(review, { rank: order.indexOf(String(prId)) + 1 || 1, of: Math.max(order.length, 1), sha, model: d.modelName })}${diffPlan.excluded.length === 0 && !diffPlan.truncated ? '' : `\n\n**Reviewed diff:** ${shownCount} of ${patchFiles.length} file(s) shown${diffPlan.truncated ? ' (diff truncated to budget)' : ''}${diffPlan.excluded.length ? `, ${diffPlan.excluded.length} excluded (locks, build output or over budget)` : ''}. Score reflects only the shown diff.`}`;
  }));
  const body = sections.join('\n\n');

  if (previous?.commentId) {
    await d.gh.updateComment(installation, repo, previous.commentId, body);
  } else {
    const id = await d.gh.postComment(installation, repo, pr.number, body);
    await d.db.aiReview.updateMany({ where: { id: { in: results.map((r) => r.saved.id) } }, data: { commentId: id } });
  }
  return 'reviewed';
}
