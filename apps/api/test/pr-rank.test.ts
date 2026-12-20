import { PullRequestState } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runPrReview, type ReviewGithub } from '../src/ai/pipeline.js';
import { rankBountyPrs } from '../src/ai/ranking.js';
import type { ModelPort } from '../src/ai/review.js';
import type { Review } from '../src/ai/schema.js';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { buildServer } from '../src/server.js';

// #97: the bounty page and the PR comment rank PRs with the same rankPrs inputs.

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgresql://skillescrow:skillescrow@localhost:5432/skillescrow_test');
afterAll(() => db.$disconnect());
const cfg = loadConfig({ DATABASE_URL: 'x', BOUNTY_CONTRACT_ID: 'CCEKBPYCWKNTXIQLXJHVAF7RYGUZZ6MITA7VVJBOK5BHXUO44ELZ4F4V', SESSION_SECRET: 's'.repeat(32), CSRF_SECRET: 'c'.repeat(32), GITHUB_WEBHOOK_SECRET: 'hooksecret', LOG_LEVEL: 'silent' });
const app = () => buildServer(cfg, { insert: async () => true, remove: async () => {}, enqueue: async () => {} }, { db, csrfSecret: cfg.CSRF_SECRET });

beforeEach(async () => {
  await db.$executeRawUnsafe('TRUNCATE "AiReview","PullRequestBounty","PullRequest","Payout","Bounty","Repo","Installation" CASCADE');
  await db.installation.create({ data: { id: 9n, accountLogin: 'o', accountType: 'User' } });
  await db.repo.create({ data: { id: 100n, installationId: 9n, fullName: 'o/r', private: false } });
  for (const id of [1n, 2n]) {
    await db.bounty.create({ data: { id, repoId: 100n, issueNumber: Number(id) + 6, issueTitle: 'Retry', issueUrl: '', criteria: ['retries'], maintainer: 'GM', token: 'C', amount: '1', feeBps: 300, deadline: new Date('2030-01-01'), relayerAllowed: true, status: 'OPEN', fundTx: 't', createdAt: new Date() } });
  }
});

interface PrSpec {
  id: bigint; number: number; verdict: Review['verdict']; score: number;
  ci?: string | null; flags?: string[]; createdAt?: Date | null; state?: PullRequestState; bountyId?: bigint;
}
async function seed(p: PrSpec) {
  const bountyId = p.bountyId ?? 1n;
  await db.pullRequest.upsert({
    where: { id: p.id },
    create: { id: p.id, number: p.number, authorGithubId: 5n, authorLogin: `u${p.number}`, headSha: 'h', state: p.state ?? PullRequestState.OPEN, createdAt: p.createdAt ?? null },
    update: {},
  });
  await db.pullRequestBounty.create({ data: { prId: p.id, bountyId } });
  await db.aiReview.create({ data: { prId: p.id, bountyId, headSha: `h${bountyId}`, model: 'm', verdict: p.verdict, score: p.score, result: { summary: 's' }, flags: p.flags ?? [], inputTokens: 1, outputTokens: 1, ciConclusion: p.ci ?? null } });
}
const ranks = async (bountyId = 1n) => Object.fromEntries(await rankBountyPrs(db, bountyId));

describe('rankBountyPrs', () => {
  it('orders by verdict, then score', async () => {
    await seed({ id: 10n, number: 1, verdict: 'partially_meets', score: 95 });
    await seed({ id: 11n, number: 2, verdict: 'likely_meets', score: 70 });
    await seed({ id: 12n, number: 3, verdict: 'likely_meets', score: 80 });
    expect(await ranks()).toEqual({ '12': 1, '11': 2, '10': 3 });
  });

  it('breaks a verdict and score tie on CI, which the old page sort ignored', async () => {
    await seed({ id: 10n, number: 1, verdict: 'likely_meets', score: 80, ci: 'failure' });
    await seed({ id: 11n, number: 2, verdict: 'likely_meets', score: 80, ci: 'pending' });
    await seed({ id: 12n, number: 3, verdict: 'likely_meets', score: 80, ci: 'success' });
    expect(await ranks()).toEqual({ '12': 1, '11': 2, '10': 3 });
  });

  it('then on earliest submission, with unknown submission times last', async () => {
    await seed({ id: 10n, number: 1, verdict: 'likely_meets', score: 80, ci: 'success', createdAt: null });
    await seed({ id: 11n, number: 2, verdict: 'likely_meets', score: 80, ci: 'success', createdAt: new Date('2026-11-03') });
    await seed({ id: 12n, number: 3, verdict: 'likely_meets', score: 80, ci: 'success', createdAt: new Date('2026-11-01') });
    expect(await ranks()).toEqual({ '12': 1, '11': 2, '10': 3 });
  });

  it('falls back to the ci_failing flag for reviews stored before the CI column existed', async () => {
    await seed({ id: 10n, number: 1, verdict: 'likely_meets', score: 80, flags: ['ci_failing'] });
    await seed({ id: 11n, number: 2, verdict: 'likely_meets', score: 80 });
    expect(await ranks()).toEqual({ '11': 1, '10': 2 });
  });

  it('leaves closed, merged and unreviewed PRs unranked', async () => {
    await seed({ id: 10n, number: 1, verdict: 'likely_meets', score: 99, state: PullRequestState.CLOSED });
    await seed({ id: 11n, number: 2, verdict: 'likely_meets', score: 99, state: PullRequestState.MERGED });
    await seed({ id: 12n, number: 3, verdict: 'does_not_meet', score: 10 });
    await db.pullRequest.create({ data: { id: 13n, number: 4, authorGithubId: 5n, authorLogin: 'u4', headSha: 'h', state: PullRequestState.OPEN } });
    await db.pullRequestBounty.create({ data: { prId: 13n, bountyId: 1n } });
    expect(await ranks()).toEqual({ '12': 1 });
  });

  it("uses each PR's review for this bounty only", async () => {
    // PR 10 is weak on bounty 1 but strong on bounty 2; PR 11 is the reverse
    await seed({ id: 10n, number: 1, verdict: 'does_not_meet', score: 10, bountyId: 1n });
    await seed({ id: 10n, number: 1, verdict: 'likely_meets', score: 90, bountyId: 2n });
    await seed({ id: 11n, number: 2, verdict: 'likely_meets', score: 60, bountyId: 1n });
    await seed({ id: 11n, number: 2, verdict: 'does_not_meet', score: 5, bountyId: 2n });
    expect(await ranks(1n)).toEqual({ '11': 1, '10': 2 });
    expect(await ranks(2n)).toEqual({ '10': 1, '11': 2 });
  });
});

describe('GET /bounties/:id rank', () => {
  it('returns rank per PR from rankPrs, and null for unranked PRs', async () => {
    // the old page sort (verdict, then score) would tie these two; CI decides
    await seed({ id: 10n, number: 1, verdict: 'likely_meets', score: 80, ci: 'failure' });
    await seed({ id: 11n, number: 2, verdict: 'likely_meets', score: 80, ci: 'success' });
    await seed({ id: 12n, number: 3, verdict: 'likely_meets', score: 99, state: PullRequestState.CLOSED });
    const a = await app();
    const r = await a.inject('/bounties/1');
    expect(r.statusCode).toBe(200);
    const byNumber = Object.fromEntries((r.json().prs as { number: number; rank: number | null }[]).map((p) => [p.number, p.rank]));
    expect(byNumber).toEqual({ 2: 1, 1: 2, 3: null });
  });
});

describe('PR comment and bounty page agree', () => {
  it('the rank in the review comment equals the rank the API returns', async () => {
    let review: Review = { verdict: 'likely_meets', score: 80, criteria: [{ criterion: 'retries', derived: false, status: 'met', evidence: 'a.ts:1' }], summary: 'ok', risks: [], flags: [], questions_for_maintainer: [] };
    let ci: 'success' | 'failure' = 'failure';
    let opened = '2026-11-01T00:00:00Z';
    const posted = new Map<number, string>();
    const model: ModelPort = { complete: async () => ({ output: review, inputTokens: 1, outputTokens: 1 }) };
    const gh: ReviewGithub = {
      getIssue: async () => ({ title: 'Retry', body: 'b' }),
      getPull: async () => ({ title: 't', body: 'Closes #7', draft: false, state: 'open', head: { sha: 'a'.repeat(40) }, created_at: opened }),
      getPullFiles: async () => [{ filename: 'src/a.ts', additions: 1, deletions: 0, patch: '+x()' }] as never,
      getCiConclusion: async () => ci,
      getReadmeExcerpt: async () => '',
      postComment: async (_i, _r, n, b) => (posted.set(n, b), BigInt(900 + n)),
      updateComment: async () => {},
    };
    const deps = { db, gh, model, modelName: 'm', now: () => new Date('2026-11-02T12:00:00Z') };
    for (const [id, n] of [[20n, 1], [21n, 2]] as const) {
      await db.pullRequest.create({ data: { id, number: n, authorGithubId: 5n, authorLogin: `u${n}`, headSha: 'x', state: PullRequestState.OPEN } });
      await db.pullRequestBounty.create({ data: { prId: id, bountyId: 1n } });
    }
    await runPrReview(deps as never, 20n); // failing CI, opened first
    ci = 'success'; opened = '2026-11-02T00:00:00Z'; review = { ...review };
    await runPrReview(deps as never, 21n); // same verdict and score, green CI

    expect(posted.get(2)).toContain('Rank 1 of 2');
    const prs = (await (await app()).inject('/bounties/1')).json().prs as { number: number; rank: number | null }[];
    expect(prs.find((p) => p.number === 2)!.rank).toBe(1);
    expect(prs.find((p) => p.number === 1)!.rank).toBe(2);
  });
});
