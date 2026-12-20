import { readFileSync } from 'node:fs';
import { PullRequestState } from '@prisma/client';
import { formatCommandHelp, formatCommandTable } from '@skillescrow/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db.js';
import { handleIssueComment, type CommandDeps, type IssueCommentPayload } from '../src/github/commands.js';

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgresql://skillescrow:skillescrow@localhost:5432/skillescrow_test');
afterAll(() => db.$disconnect());

let comments: string[];
let perm = 'write';
const deps = (): CommandDeps => ({
  db,
  gh: {
    getPermission: async () => perm,
    postComment: async (_i, _r, _n, body) => (comments.push(body), BigInt(1000 + comments.length)),
  },
  webUrl: 'https://app.test',
  tokens: {
    USDC: { address: 'CUSDC', min: 10_000_000n, max: 5_000_000_000n },
    XLM: { address: 'CXLM', min: 10_000_000n, max: 5_000_000_000n },
  },
  minDays: 1,
  maxDays: 90,
});
const payload = (body: string, over: Partial<IssueCommentPayload> = {}): IssueCommentPayload => ({
  installation: { id: 9 },
  repository: { id: 100, full_name: 'o/r' },
  issue: { number: 7, state: 'open' },
  comment: { id: 1, body, user: { id: 55, login: 'maint', type: 'User' } },
  ...over,
});

beforeEach(async () => {
  comments = [];
  perm = 'write';
  await db.$executeRawUnsafe('TRUNCATE "Payout","Dispute","AuditLog","PullRequestBounty","PullRequest","Bounty","FundingIntent","Repo","Installation" CASCADE');
  await db.installation.create({ data: { id: 9n, accountLogin: 'o', accountType: 'User' } });
  await db.repo.create({ data: { id: 100n, installationId: 9n, fullName: 'o/r', private: false } });
});

describe('/bounty fund', () => {
  it('creates an intent and replies with a funding link', async () => {
    expect(await handleIssueComment(deps(), payload('/bounty 50 USDC 14d'))).toBe('intent-created');
    const i = await db.fundingIntent.findFirstOrThrow();
    expect(i.amount.toString()).toBe('500000000');
    expect(i.token).toBe('CUSDC');
    expect(i.durationDays).toBe(14);
    expect(i.requestedBy).toBe(55n);
    expect(i.commentId).toBe(1001n);
    expect(comments[0]).toContain(`https://app.test/fund/${i.id}`);
    expect(comments[0]).toContain('50.00 USDC');
  });
  it('requires write permission', async () => {
    perm = 'read';
    expect(await handleIssueComment(deps(), payload('/bounty 50'))).toBe('denied');
    expect(await db.fundingIntent.count()).toBe(0);
  });
  it('rejects closed issues, PRs, and active bounties', async () => {
    expect(await handleIssueComment(deps(), payload('/bounty 50', { issue: { number: 7, state: 'closed' } }))).toBe('rejected:closed');
    expect(await handleIssueComment(deps(), payload('/bounty 50', { issue: { number: 7, state: 'open', pull_request: {} } }))).toBe('rejected:pr');
    await db.bounty.create({ data: { id: 1n, repoId: 100n, issueNumber: 7, issueTitle: '', issueUrl: '', criteria: [], maintainer: 'G', token: 'CUSDC', amount: '1', feeBps: 300, deadline: new Date(), relayerAllowed: true, status: 'OPEN', fundTx: 't', createdAt: new Date() } });
    expect(await handleIssueComment(deps(), payload('/bounty 50'))).toBe('rejected:active');
    expect(await db.fundingIntent.count()).toBe(0);
  });
  it('enforces amount and duration limits', async () => {
    expect(await handleIssueComment(deps(), payload('/bounty 0.5'))).toBe('rejected:amount');
    expect(await handleIssueComment(deps(), payload('/bounty 501'))).toBe('rejected:amount');
    expect(await handleIssueComment(deps(), payload('/bounty 5 USDC 91d'))).toBe('rejected:duration');
    expect(await handleIssueComment(deps(), payload('/bounty 5 USDC 1d'))).toBe('intent-created');
  });
  it('ignores bots, non-commands, and later lines; helps on errors', async () => {
    const bot = payload('/bounty 50');
    bot.comment.user.type = 'Bot';
    expect(await handleIssueComment(deps(), bot)).toBe('ignored:bot');
    expect(await handleIssueComment(deps(), payload('thanks!\n/bounty 50'))).toBe('ignored:not-a-command');
    expect(await handleIssueComment(deps(), payload('/bounty abc'))).toBe('error');
    expect(comments).toHaveLength(1);
    expect(await handleIssueComment(deps(), payload('/bounty help'))).toBe('help');
  });
});

describe('command help from shared metadata (#135)', () => {
  it('replies to /bounty help with the shared help text, which lists /bounty review', async () => {
    expect(await handleIssueComment(deps(), payload('/bounty help'))).toBe('help');
    expect(comments.at(-1)).toBe(formatCommandHelp());
    expect(comments.at(-1)).toContain('`/bounty review`');
  });
  it('appends the same help to error replies', async () => {
    expect(await handleIssueComment(deps(), payload('/bounty abc'))).toBe('error');
    expect(comments.at(-1)?.endsWith(formatCommandHelp())).toBe(true);
  });
  it('keeps the README command table identical to the shared metadata', () => {
    const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');
    expect(readme, 'README "Bot commands" table is out of date; paste formatCommandTable() output').toContain(formatCommandTable());
  });
});

describe('/bounty dispute', () => {
  beforeEach(async () => {
    await db.bounty.create({ data: { id: 1n, repoId: 100n, issueNumber: 7, issueTitle: '', issueUrl: '', criteria: [], maintainer: 'G', maintainerGithubId: 55n, token: 'CUSDC', amount: '1', feeBps: 300, deadline: new Date(), relayerAllowed: true, status: 'OPEN', fundTx: 't', createdAt: new Date() } });
    await db.pullRequest.create({ data: { id: 5n, number: 3, authorGithubId: 77n, authorLogin: 'contrib', headSha: 'abc', state: PullRequestState.OPEN } });
    await db.pullRequestBounty.create({ data: { prId: 5n, bountyId: 1n } });
  });
  it('lets the maintainer and a PR author open one, but not strangers', async () => {
    expect(await handleIssueComment(deps(), payload('/bounty dispute not paid'))).toBe('dispute-requested');
    const c = payload('/bounty dispute unfair');
    c.comment.user = { id: 77, login: 'contrib', type: 'User' };
    expect(await handleIssueComment(deps(), c)).toBe('dispute-requested');
    const s = payload('/bounty dispute hi');
    s.comment.user = { id: 1, login: 'rando', type: 'User' };
    expect(await handleIssueComment(deps(), s)).toBe('denied');
    expect(await db.dispute.count()).toBe(2);
    expect(await db.auditLog.count()).toBe(2);
  });
  it('rejects when there is no bounty', async () => {
    expect(await handleIssueComment(deps(), payload('/bounty dispute x', { issue: { number: 99, state: 'open' } }))).toBe('rejected:no-bounty');
  });
});

describe('/bounty review (on a PR)', () => {
  let requested: bigint[];
  const withReview = (): CommandDeps => ({ ...deps(), requestReview: async (id) => void requested.push(id) });
  beforeEach(async () => {
    requested = [];
    await db.bounty.create({ data: { id: 1n, repoId: 100n, issueNumber: 7, issueTitle: '', issueUrl: '', criteria: [], maintainer: 'G', maintainerGithubId: 55n, token: 'CUSDC', amount: '1', feeBps: 300, deadline: new Date(), relayerAllowed: true, status: 'OPEN', fundTx: 't', createdAt: new Date() } });
    await db.pullRequest.create({ data: { id: 5n, number: 12, authorGithubId: 77n, authorLogin: 'contrib', headSha: 'abc', state: PullRequestState.OPEN } });
    await db.pullRequestBounty.create({ data: { prId: 5n, bountyId: 1n } });
  });
  const onPr = (n: number) => payload('/bounty review', { issue: { number: n, state: 'open', pull_request: {} } });

  it('queues a forced re-review for a linked PR when a writer asks', async () => {
    expect(await handleIssueComment(withReview(), onPr(12))).toBe('review-requested');
    expect(requested).toEqual([5n]);
    expect(comments[0]).toContain('Re-review queued');
  });
  it('refuses non-writers, unlinked PRs, and does nothing on plain issues', async () => {
    perm = 'read';
    expect(await handleIssueComment(withReview(), onPr(12))).toBe('denied');
    perm = 'write';
    expect(await handleIssueComment(withReview(), onPr(99))).toBe('rejected:not-linked');
    expect(await handleIssueComment(withReview(), payload('/bounty review'))).toBe('ignored:review-not-on-issues');
    expect(requested).toEqual([]);
  });
});

describe('/bounty replaces earlier funding links (#92)', () => {
  const at = (iso: string) => () => new Date(iso);
  it('expires the same requester\'s open links on the issue when a new one is created', async () => {
    expect(await handleIssueComment({ ...deps(), now: at('2026-12-01T10:00:00Z') }, payload('/bounty 50'))).toBe('intent-created');
    const first = await db.fundingIntent.findFirstOrThrow();
    expect(await handleIssueComment({ ...deps(), now: at('2026-12-01T11:00:00Z') }, payload('/bounty 80 XLM'))).toBe('intent-created');

    const [old, current] = await db.fundingIntent.findMany({ orderBy: { createdAt: 'asc' } });
    expect(old!.id).toBe(first.id);
    expect(old!.expiresAt).toEqual(new Date('2026-12-01T11:00:00Z'));
    expect(old!.supersededAt).toEqual(new Date('2026-12-01T11:00:00Z'));
    expect(current!.supersededAt).toBeNull();
    expect(current!.expiresAt).toEqual(new Date('2026-12-02T11:00:00Z'));
  });
  it('leaves other requesters, other issues, and used or already expired links alone', async () => {
    const base = { repoId: 100n, token: 'CUSDC', amount: '1', durationDays: 14, commentId: 1n };
    const later = new Date('2026-12-02T00:00:00Z');
    await db.fundingIntent.createMany({ data: [
      { id: 'other-user-link', issueNumber: 7, requestedBy: 66n, expiresAt: later, ...base },
      { id: 'other-issue-link', issueNumber: 8, requestedBy: 55n, expiresAt: later, ...base },
      { id: 'used-link-xxxxx', issueNumber: 7, requestedBy: 55n, expiresAt: later, usedAt: new Date('2026-12-01T09:00:00Z'), ...base },
      { id: 'expired-link-xx', issueNumber: 7, requestedBy: 55n, expiresAt: new Date('2026-12-01T08:00:00Z'), ...base },
    ] });
    expect(await handleIssueComment({ ...deps(), now: at('2026-12-01T10:00:00Z') }, payload('/bounty 50'))).toBe('intent-created');
    const superseded = await db.fundingIntent.findMany({ where: { supersededAt: { not: null } } });
    expect(superseded).toEqual([]);
  });
  it('does not touch earlier links when the new request is rejected', async () => {
    await handleIssueComment({ ...deps(), now: at('2026-12-01T10:00:00Z') }, payload('/bounty 50'));
    expect(await handleIssueComment({ ...deps(), now: at('2026-12-01T11:00:00Z') }, payload('/bounty 0.5'))).toBe('rejected:amount');
    expect((await db.fundingIntent.findFirstOrThrow()).supersededAt).toBeNull();
  });
});

describe('/bounty status (#93)', () => {
  const at = (iso: string) => () => new Date(iso);
  const stranger = (body = '/bounty status') => {
    const p = payload(body);
    p.comment.user = { id: 1, login: 'rando', type: 'User' };
    return p;
  };
  const bounty = (over: Record<string, unknown> = {}) => db.bounty.create({ data: {
    id: 42n, repoId: 100n, issueNumber: 7, issueTitle: '', issueUrl: '', criteria: [], maintainer: 'G', maintainerGithubId: 55n,
    token: 'CUSDC', amount: '500000000', feeBps: 300, deadline: new Date('2026-12-31T12:00:00Z'), relayerAllowed: true,
    status: 'OPEN', fundTx: 't', createdAt: new Date('2026-12-01T00:00:00Z'), ...over,
  } });

  it('answers anyone, even without repo permissions, with the bounty summary', async () => {
    perm = 'none';
    await bounty();
    await db.pullRequest.create({ data: { id: 6n, number: 15, authorGithubId: 78n, authorLogin: 'bob', headSha: 'def', state: PullRequestState.MERGED } });
    await db.pullRequest.create({ data: { id: 5n, number: 12, authorGithubId: 77n, authorLogin: 'alice', headSha: 'abc', state: PullRequestState.OPEN } });
    await db.pullRequestBounty.createMany({ data: [{ prId: 5n, bountyId: 42n }, { prId: 6n, bountyId: 42n }] });
    await db.payout.create({ data: { bountyId: 42n, prNumber: 15, winnerGithubId: 78n, status: 'QUEUED', idempotencyKey: 'k1' } });

    expect(await handleIssueComment(deps(), stranger())).toBe('status');
    expect(comments).toEqual([[
      '**Bounty: 50.00 USDC**, open.',
      '',
      '- Deadline: 2026-12-31 12:00 UTC',
      '- Linked pull requests: #12 by @alice (open), #15 by @bob (merged)',
      '- Payout: queued (PR #15)',
      '',
      '[View the bounty](https://app.test/b/42)',
    ].join('\n')]);
  });
  it('reports a bounty with no PRs or payout yet, in its own token', async () => {
    await bounty({ token: 'CXLM', status: 'DISPUTED' });
    expect(await handleIssueComment(deps(), stranger())).toBe('status');
    expect(comments[0]).toContain('**Bounty: 50.00 XLM**, disputed.');
    expect(comments[0]).toContain('- Linked pull requests: none yet');
    expect(comments[0]).toContain('- Payout: none yet');
  });
  it('says when there is no bounty, mentioning a pending funding link', async () => {
    expect(await handleIssueComment({ ...deps(), now: at('2026-12-01T10:00:00Z') }, stranger())).toBe('status:none');
    expect(comments.at(-1)).toBe('There is no bounty on this issue.');

    await handleIssueComment({ ...deps(), now: at('2026-12-01T10:00:00Z') }, payload('/bounty 50'));
    expect(await handleIssueComment({ ...deps(), now: at('2026-12-01T11:00:00Z') }, stranger())).toBe('status:none');
    expect(comments.at(-1)).toBe('There is no bounty on this issue. A funding link was requested and is valid until 2026-12-02 10:00 UTC.');
  });
  it('is rate limited per issue: one reply per cooldown, other issues unaffected', async () => {
    await bounty();
    const d = (iso: string): CommandDeps => ({ ...deps(), now: at(iso), statusCooldownMs: 5 * 60_000 });
    expect(await handleIssueComment(d('2026-12-01T10:00:00Z'), stranger())).toBe('status');
    expect(await handleIssueComment(d('2026-12-01T10:04:59Z'), stranger())).toBe('rate_limited:status');
    expect(comments).toHaveLength(1);

    const otherIssue = stranger();
    otherIssue.issue = { number: 8, state: 'open' };
    expect(await handleIssueComment(d('2026-12-01T10:01:00Z'), otherIssue)).toBe('status:none');

    expect(await handleIssueComment(d('2026-12-01T10:05:01Z'), stranger())).toBe('status');
    expect(comments).toHaveLength(3);
  });
  it('points to the issue when used on a pull request', async () => {
    const onPr = payload('/bounty status', { issue: { number: 12, state: 'open', pull_request: {} } });
    expect(await handleIssueComment(deps(), onPr)).toBe('rejected:pr');
    expect(comments[0]).toContain('works on the bountied issue');
  });
  it('is listed in /bounty help', async () => {
    await handleIssueComment(deps(), payload('/bounty help'));
    expect(comments[0]).toContain('`/bounty status`');
  });
});
