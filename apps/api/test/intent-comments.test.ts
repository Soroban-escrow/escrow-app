import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db.js';
import { GithubError } from '../src/github/client.js';
import { syncFundingIntentComments, type IntentCommentDeps } from '../src/github/intent-comments.js';

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgresql://skillescrow:skillescrow@localhost:5432/skillescrow_test');
afterAll(() => db.$disconnect());

const NOW = new Date('2026-12-02T12:00:00Z');
let edits: { installation: bigint; repo: string; commentId: bigint; body: string }[];
let fail: (commentId: bigint) => Error | null;
const deps = (over: Partial<IntentCommentDeps> = {}): IntentCommentDeps => ({
  db,
  gh: {
    updateComment: async (installation, repo, commentId, body) => {
      const e = fail(commentId);
      if (e) throw e;
      edits.push({ installation, repo, commentId, body });
    },
  },
  webUrl: 'https://app.test',
  symbolFor: (t) => (t === 'CUSDC' ? 'USDC' : 'XLM'),
  now: () => NOW,
  ...over,
});
const intent = (id: string, commentId: bigint, over: Record<string, unknown> = {}) => db.fundingIntent.create({ data: {
  id, repoId: 100n, issueNumber: 7, requestedBy: 55n, token: 'CUSDC', amount: '500000000', durationDays: 14, commentId,
  expiresAt: new Date('2026-12-03T00:00:00Z'), createdAt: new Date('2026-12-02T00:00:00Z'), ...over,
} });
const state = async (id: string) => (await db.fundingIntent.findUniqueOrThrow({ where: { id } })).commentState;

beforeEach(async () => {
  edits = [];
  fail = () => null;
  await db.$executeRawUnsafe('TRUNCATE "Payout","PullRequestBounty","PullRequest","Bounty","FundingSubmission","FundingIntent","Repo","Installation" CASCADE');
  await db.installation.create({ data: { id: 9n, accountLogin: 'o', accountType: 'User' } });
  await db.repo.create({ data: { id: 100n, installationId: 9n, fullName: 'o/r', private: false } });
});

describe('syncFundingIntentComments (#91)', () => {
  it('edits a used link\'s comment to say it is funded, with a link to the bounty', async () => {
    await intent('used-link', 1001n, { usedAt: new Date('2026-12-02T11:00:00Z') });
    await db.bounty.create({ data: { id: 42n, repoId: 100n, issueNumber: 7, issueTitle: '', issueUrl: '', criteria: [], maintainer: 'G', token: 'CUSDC', amount: '500000000', feeBps: 300, deadline: new Date(), relayerAllowed: true, status: 'OPEN', fundTx: 't', createdAt: new Date() } });

    expect(await syncFundingIntentComments(deps())).toEqual(['funded:used-link']);
    expect(edits).toEqual([{
      installation: 9n, repo: 'o/r', commentId: 1001n,
      body: '**Bounty funded: 50.00 USDC**, open for 14 days.\n\nThis funding link has been used. [View the bounty](https://app.test/b/42).',
    }]);
    expect(await state('used-link')).toBe('funded');
  });

  it('edits an expired link\'s comment to say it expired and how to start over', async () => {
    await intent('expired-link', 1002n, { expiresAt: new Date('2026-12-02T10:30:00Z') });
    expect(await syncFundingIntentComments(deps())).toEqual(['expired:expired-link']);
    expect(edits[0]!.body).toBe(
      '~~Bounty requested: 50.00 USDC~~\n\n' +
      'This funding link expired on 2026-12-02 10:30 UTC without being used. ' +
      'To start over, comment `/bounty <amount> [USDC|XLM] [days]d` on this issue to request a new funding link.',
    );
    expect(edits[0]!.body).not.toContain('https://app.test/fund/');
    expect(await state('expired-link')).toBe('expired');
  });

  it('says a link replaced by a newer /bounty was replaced (#92)', async () => {
    await intent('replaced-link', 1003n, { expiresAt: new Date('2026-12-02T11:00:00Z'), supersededAt: new Date('2026-12-02T11:00:00Z') });
    expect(await syncFundingIntentComments(deps())).toEqual(['superseded:replaced-link']);
    expect(edits[0]!.body).toContain('replaced by a newer `/bounty` request');
  });

  it('leaves open links and already-updated or pre-existing comments alone, and edits each comment once', async () => {
    await intent('open-link', 1004n);
    await intent('done-link', 1005n, { expiresAt: new Date('2026-12-01T00:00:00Z'), commentState: 'expired' });
    await intent('legacy-link', 1006n, { expiresAt: new Date('2026-11-01T00:00:00Z'), commentState: 'untracked' });
    await intent('due-link', 1007n, { expiresAt: new Date('2026-12-02T11:00:00Z') });

    expect(await syncFundingIntentComments(deps())).toEqual(['expired:due-link']);
    expect(await syncFundingIntentComments(deps())).toEqual([]);
    expect(edits.map((e) => e.commentId)).toEqual([1007n]);
    expect(await state('open-link')).toBeNull();
  });

  it('corrects an expired comment when the funding lands after the link expired', async () => {
    await intent('late-link', 1008n, { expiresAt: new Date('2026-12-02T10:00:00Z'), commentState: 'expired', usedAt: new Date('2026-12-02T11:00:00Z') });
    expect(await syncFundingIntentComments(deps())).toEqual(['funded:late-link']);
    expect(edits[0]!.body).toContain('**Bounty funded: 50.00 USDC**');
  });

  it('retries a failed edit on the next pass without stopping the rest', async () => {
    await intent('flaky-link', 1009n, { expiresAt: new Date('2026-12-02T10:00:00Z'), createdAt: new Date('2026-12-01T00:00:00Z') });
    await intent('fine-link', 1010n, { expiresAt: new Date('2026-12-02T10:00:00Z') });
    fail = (id) => (id === 1009n ? new GithubError(502, 'PATCH /repos/o/r/issues/comments/1009: 502') : null);

    expect(await syncFundingIntentComments(deps())).toEqual(['expired:fine-link']);
    expect(await state('flaky-link')).toBeNull();

    fail = () => null;
    expect(await syncFundingIntentComments(deps())).toEqual(['expired:flaky-link']);
  });

  it('marks a deleted comment as gone instead of retrying it forever', async () => {
    await intent('deleted-comment', 1011n, { expiresAt: new Date('2026-12-02T10:00:00Z') });
    fail = () => new GithubError(404, 'PATCH /repos/o/r/issues/comments/1011: 404');
    expect(await syncFundingIntentComments(deps())).toEqual(['gone:deleted-comment']);
    expect(await syncFundingIntentComments(deps())).toEqual([]);
  });

  it('edits at most batchSize comments per pass', async () => {
    for (let n = 0; n < 3; n++) await intent(`batch-link-${n}`, BigInt(1100 + n), { expiresAt: new Date('2026-12-02T10:00:00Z') });
    expect(await syncFundingIntentComments(deps({ batchSize: 2 }))).toHaveLength(2);
    expect(await syncFundingIntentComments(deps({ batchSize: 2 }))).toHaveLength(1);
  });
});
