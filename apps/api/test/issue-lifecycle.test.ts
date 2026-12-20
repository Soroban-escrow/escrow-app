import { PullRequestState } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/db.js';
import { refreshBountyCard, type GithubApi } from '../src/github/sync.js';
import {
  dispatchWebhook, issueClosedComment, ISSUE_CLOSED_ACTION, ISSUE_DELETED_ACTION, ISSUE_TRANSFERRED_ACTION, type DispatchDeps,
} from '../src/worker/dispatch.js';

// #95: closed, deleted and transferred bountied issues.

const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgresql://skillescrow:skillescrow@localhost:5432/skillescrow_test');
afterAll(() => db.$disconnect());

let notifications: { bountyId: bigint; prNumber: number; message: string }[];
let cards: string[];
let refreshed: bigint[];
let failNotify: boolean;
const gh: GithubApi = {
  getIssue: async () => { throw new Error('offline'); },
  postComment: async (_i, _r, _n, body) => (cards.push(body), 555n),
  updateComment: async (_i, _r, _id, body) => void cards.push(body),
  setBountyLabel: async () => {},
  clearBountyLabel: async () => {},
};
const deps = (): DispatchDeps => ({
  db,
  commands: {} as never,
  pulls: {} as never,
  notifier: {
    notify: async (b, pr, m) => {
      if (failNotify) throw new Error('GitHub down');
      notifications.push({ bountyId: b, prNumber: pr, message: m });
    },
  },
  refreshCard: async (id) => {
    refreshed.push(id);
    await refreshBountyCard({ db, gh, webUrl: 'https://app.test', symbolFor: () => 'USDC' }, id);
  },
});

const DEADLINE = new Date('2030-03-01T00:00:00Z');
beforeEach(async () => {
  notifications = []; cards = []; refreshed = []; failNotify = false;
  await db.$executeRawUnsafe('TRUNCATE "AuditLog","Payout","PullRequestBounty","PullRequest","Bounty","Repo","Installation" CASCADE');
  await db.installation.create({ data: { id: 9n, accountLogin: 'o', accountType: 'User' } });
  await db.repo.create({ data: { id: 100n, installationId: 9n, fullName: 'o/r', private: false } });
  await db.bounty.create({ data: { id: 1n, repoId: 100n, issueNumber: 7, issueTitle: 'Retry', issueUrl: 'https://github.com/o/r/issues/7', criteria: [], maintainer: 'GM', token: 'C', amount: '500000000', feeBps: 300, deadline: DEADLINE, relayerAllowed: true, status: 'OPEN', fundTx: 't', createdAt: new Date() } });
});

const issueEvent = (action: string, extra: Record<string, unknown> = {}) => ({
  action, repository: { id: 100, full_name: 'o/r' }, sender: { id: 42, login: 'maint' },
  issue: { number: 7, title: 'Retry', body: null, closed_at: '2026-12-19T10:00:00Z', ...extra },
});
const linkPr = async (id: bigint, state: PullRequestState) => {
  await db.pullRequest.create({ data: { id, number: Number(id), authorGithubId: 5n, authorLogin: 'dev', headSha: 'h', state } });
  await db.pullRequestBounty.create({ data: { prId: id, bountyId: 1n } });
};
const bounty = () => db.bounty.findUniqueOrThrow({ where: { id: 1n } });

describe('issues.closed', () => {
  it('without a merged PR: comments that funds stay in escrow, marks the bounty and refreshes the card', async () => {
    expect(await dispatchWebhook(deps(), 'issues', issueEvent('closed', { state_reason: 'not_planned' }))).toBe('issues.closed:1');
    expect(notifications).toEqual([{ bountyId: 1n, prNumber: 0, message: issueClosedComment(DEADLINE) }]);
    expect(notifications[0]!.message).toContain('stay in escrow until the refund window opens on 2030-03-01');
    expect((await bounty()).issueClosedAt).toEqual(new Date('2026-12-19T10:00:00Z'));
    expect(refreshed).toEqual([1n]);
    expect(cards.at(-1)).toContain('**Issue closed** without a merged pull request');
    expect(cards.at(-1)).not.toContain('How to claim');
    expect(await db.auditLog.count({ where: { action: ISSUE_CLOSED_ACTION, target: 'bounty:1' } })).toBe(1);
  });

  it('a closed linked PR does not count as merged', async () => {
    await linkPr(50n, PullRequestState.CLOSED);
    expect(await dispatchWebhook(deps(), 'issues', issueEvent('closed', { state_reason: 'completed' }))).toBe('issues.closed:1');
    expect(notifications).toHaveLength(1);
  });

  it('stays quiet when a linked PR was merged (the payout flow owns it)', async () => {
    await linkPr(50n, PullRequestState.MERGED);
    expect(await dispatchWebhook(deps(), 'issues', issueEvent('closed', { state_reason: 'completed' }))).toBe('issues.closed:0');
    expect(notifications).toEqual([]);
    expect((await bounty()).issueClosedAt).toBeNull();
  });

  it('a "completed" close with an open linked PR waits for the merge webhook', async () => {
    await linkPr(50n, PullRequestState.OPEN);
    expect(await dispatchWebhook(deps(), 'issues', issueEvent('closed', { state_reason: 'completed' }))).toBe('issues.closed:0');
    expect(notifications).toEqual([]);
  });

  it('comments once even when the webhook is delivered twice', async () => {
    await dispatchWebhook(deps(), 'issues', issueEvent('closed'));
    expect(await dispatchWebhook(deps(), 'issues', issueEvent('closed'))).toBe('issues.closed:0');
    expect(notifications).toHaveLength(1);
  });

  it('ignores settled bounties', async () => {
    await db.bounty.update({ where: { id: 1n }, data: { status: 'REFUNDED' } });
    expect(await dispatchWebhook(deps(), 'issues', issueEvent('closed'))).toBe('issues.closed:0');
    expect(notifications).toEqual([]);
  });

  it('a failed comment still marks the bounty and refreshes the card', async () => {
    failNotify = true;
    expect(await dispatchWebhook(deps(), 'issues', issueEvent('closed'))).toBe('issues.closed:1');
    expect((await bounty()).issueClosedAt).not.toBeNull();
    expect(refreshed).toEqual([1n]);
  });
});

describe('issues.reopened', () => {
  it('clears the closed note and refreshes the card', async () => {
    await dispatchWebhook(deps(), 'issues', issueEvent('closed'));
    cards = []; refreshed = [];
    expect(await dispatchWebhook(deps(), 'issues', issueEvent('reopened'))).toBe('issues.reopened:1');
    expect((await bounty()).issueClosedAt).toBeNull();
    expect(refreshed).toEqual([1n]);
    expect(cards.at(-1)).toContain('How to claim');
    // a later close is announced again
    await dispatchWebhook(deps(), 'issues', issueEvent('closed'));
    expect(notifications).toHaveLength(2);
  });
});

describe('issues.deleted', () => {
  it('records the deletion for admins and the bounty page, without calling GitHub', async () => {
    expect(await dispatchWebhook(deps(), 'issues', issueEvent('deleted'))).toBe('issues.deleted:1');
    expect((await bounty()).issueClosedAt).not.toBeNull();
    expect(await db.auditLog.count({ where: { action: ISSUE_DELETED_ACTION, target: 'bounty:1' } })).toBe(1);
    expect(notifications).toEqual([]);
    expect(refreshed).toEqual([]);
  });
});

describe('issues.transferred', () => {
  const transfer = issueEvent('transferred');
  const payload = { ...transfer, changes: { new_issue: { number: 3, html_url: 'https://github.com/other/repo/issues/3' }, new_repository: { id: 200, full_name: 'other/repo' } } };

  it('marks the issue URL as moved, keeping the original', async () => {
    expect(await dispatchWebhook(deps(), 'issues', payload)).toBe('issues.transferred:1');
    const b = await bounty();
    expect(b.issueMovedTo).toBe('https://github.com/other/repo/issues/3');
    expect(b.issueUrl).toBe('https://github.com/o/r/issues/7');
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: ISSUE_TRANSFERRED_ACTION } });
    expect(audit.data).toMatchObject({ from: 'https://github.com/o/r/issues/7', to: 'https://github.com/other/repo/issues/3', repo: 'other/repo' });
  });

  it('also marks settled bounties so their links keep working', async () => {
    await db.bounty.update({ where: { id: 1n }, data: { status: 'RELEASED' } });
    expect(await dispatchWebhook(deps(), 'issues', payload)).toBe('issues.transferred:1');
    expect((await bounty()).issueMovedTo).toBe('https://github.com/other/repo/issues/3');
  });

  it('ignores a transfer payload without the new issue', async () => {
    expect(await dispatchWebhook(deps(), 'issues', transfer)).toBe('issues.transferred:unknown_target');
    expect((await bounty()).issueMovedTo).toBeNull();
  });
});

it('other issue actions are still ignored', async () => {
  expect(await dispatchWebhook(deps(), 'issues', issueEvent('labeled'))).toBe('ignored');
});
