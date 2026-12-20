import { randomBytes } from 'node:crypto';
import { DisputeStatus, type BountyStatus, type PayoutStatus } from '@prisma/client';
import { formatCommandHelp, fromBaseUnits, parseCommand } from '@skillescrow/shared';
import type { Db } from '../db.js';
import { DISPUTE_REVIEW_HOURS } from '../disputes.js';

export interface GithubPort {
  /** repo permission of a user: admin | maintain | write | triage | read | none */
  getPermission(installationId: bigint, repoFullName: string, login: string): Promise<string>;
  /** posts an issue comment, returns its id */
  postComment(installationId: bigint, repoFullName: string, issue: number, body: string): Promise<bigint>;
}

export interface CommandDeps {
  db: Db;
  gh: GithubPort;
  webUrl: string;
  tokens: Record<'USDC' | 'XLM', { address: string; min: bigint; max: bigint }>;
  minDays: number;
  maxDays: number;
  /** #328: same caps the review pipeline enforces, so the command reply matches reality. */
  maxReviewsPerPrPerDay?: number;
  maxReviewsPerRepoPerDay?: number;
  now?: () => Date;
  /** schedules an immediate forced re-review of a PR (wired to the review queue) */
  requestReview?: (prId: bigint) => Promise<void>;
  /** #93: minimum time between two `/bounty status` replies on the same issue. Default 5 minutes. */
  statusCooldownMs?: number;
}

export interface IssueCommentPayload {
  installation?: { id: number };
  repository: { id: number; full_name: string };
  issue: { number: number; state: string; pull_request?: unknown };
  comment: { id: number; body: string; user: { id: number; login: string; type: string } };
}

const WRITERS = new Set(['admin', 'maintain', 'write']);
// Rendered from the shared command metadata, like the docs page (#135).
const HELP = formatCommandHelp();

/** Returns a short outcome string for logs/tests. Never throws on user error, only on infrastructure failure. */
export async function handleIssueComment(d: CommandDeps, p: IssueCommentPayload): Promise<string> {
  if (p.comment.user.type === 'Bot') return 'ignored:bot';
  // a repo removed from the installation (or never installed) must not accept commands
  const repoRow = await d.db.repo.findUnique({ where: { id: BigInt(p.repository.id) }, select: { active: true } });
  if (!repoRow?.active) return 'ignored:inactive-repo';
  const cmd = parseCommand(p.comment.body);
  if (!cmd) return 'ignored:not-a-command';
  const inst = p.installation ? BigInt(p.installation.id) : undefined;
  if (inst === undefined) return 'ignored:no-installation';
  const repo = p.repository.full_name;
  const reply = (body: string) => d.gh.postComment(inst, repo, p.issue.number, body);

  if (cmd.kind === 'help') return await reply(HELP), 'help';
  if (cmd.kind === 'error') return await reply(`${cmd.message}\n\n${HELP}`), 'error';
  if (cmd.kind === 'review') {
    if (!p.issue.pull_request) return 'ignored:review-not-on-issues';
    const perm = await d.gh.getPermission(inst, repo, p.comment.user.login);
    if (!WRITERS.has(perm)) return await reply(`@${p.comment.user.login} only collaborators with write access can request a review.`), 'denied';
    const pr = await d.db.pullRequest.findFirst({ where: { number: p.issue.number, bounties: { some: { bounty: { repoId: BigInt(p.repository.id) } } } } });
    if (!pr) return await reply('This pull request is not linked to a bounty, so there is nothing to review against.'), 'rejected:not-linked';
    if (!d.requestReview) return 'ignored:reviews-disabled';
    // #328: apply the daily caps here, before queueing, so the user is told
    // immediately instead of waiting for a review that will never arrive.
    const now = (d.now ?? (() => new Date()))();
    const since = new Date(now.getTime() - 86_400_000);
    const capPr = d.maxReviewsPerPrPerDay ?? 5;
    const capRepo = d.maxReviewsPerRepoPerDay ?? 50;
    const perPr = await d.db.aiReview.count({ where: { prId: pr.id, createdAt: { gte: since } } });
    const perRepo = await d.db.aiReview.count({
      where: { createdAt: { gte: since }, pr: { bounties: { some: { bounty: { repoId: BigInt(p.repository.id) } } } } },
    });
    const limited = perPr >= capPr ? 'this pull request' : perRepo >= capRepo ? 'this repository' : null;
    if (limited) {
      const oldest = await d.db.aiReview.findFirst({
        where: limited === 'this pull request'
          ? { prId: pr.id, createdAt: { gte: since } }
          : { createdAt: { gte: since }, pr: { bounties: { some: { bounty: { repoId: BigInt(p.repository.id) } } } } },
        orderBy: { createdAt: 'asc' },
      });
      const resetsAt = oldest ? new Date(oldest.createdAt.getTime() + 86_400_000).toISOString() : new Date(now.getTime() + 86_400_000).toISOString();
      return await reply(
        `Daily AI review limit reached for ${limited} (${Math.min(perPr, perRepo)}/${limited === 'this pull request' ? capPr : capRepo} today). ` +
        `The counter resets at ${resetsAt}.`,
      ), 'rate_limited';
    }
    await d.requestReview(pr.id);
    return await reply('Re-review queued. The review comment on this PR will be updated shortly.'), 'review-requested';
  }

  if (cmd.kind === 'dispute') return handleDispute(d, p, inst, reply, cmd.reason);
  if (cmd.kind === 'status') return handleStatus(d, p, reply);

  // fund
  const perm = await d.gh.getPermission(inst, repo, p.comment.user.login);
  if (!WRITERS.has(perm)) return await reply(`@${p.comment.user.login} only collaborators with write access can fund a bounty.`), 'denied';
  if (p.issue.pull_request) return await reply('Bounties can only be placed on issues, not pull requests.'), 'rejected:pr';
  if (p.issue.state !== 'open') return await reply('This issue is closed.'), 'rejected:closed';
  const active = await d.db.bounty.findFirst({
    where: { repoId: BigInt(p.repository.id), issueNumber: p.issue.number, status: { in: ['OPEN', 'DISPUTED'] } },
  });
  if (active) return await reply('This issue already has an active bounty.'), 'rejected:active';
  const tok = d.tokens[cmd.token as "USDC" | "XLM"];
  if (cmd.amount < tok.min || cmd.amount > tok.max) {
    return await reply(`Amount must be between ${fromBaseUnits(tok.min)} and ${fromBaseUnits(tok.max)} ${cmd.token}.`), 'rejected:amount';
  }
  if (cmd.days < d.minDays || cmd.days > d.maxDays) {
    return await reply(`Duration must be between ${d.minDays} and ${d.maxDays} days.`), 'rejected:duration';
  }

  const now = (d.now ?? (() => new Date()))();
  const id = randomBytes(24).toString('base64url');
  const link = `${d.webUrl}/fund/${id}`;
  const commentId = await reply(
    `**Bounty requested: ${fromBaseUnits(cmd.amount, 7, 2)} ${cmd.token}**, open for ${cmd.days} days.\n\n` +
      `@${p.comment.user.login}, [fund this bounty](${link}) to activate it (link valid 24 h).`,
  );
  const repoId = BigInt(p.repository.id);
  const requestedBy = BigInt(p.comment.user.id);
  await d.db.$transaction([
    // #92: a new /bounty replaces this requester's earlier links on the issue. Expiring them makes
    // the funding routes refuse them; the comment sweep (#91) then marks their comments replaced.
    d.db.fundingIntent.updateMany({
      where: { repoId, issueNumber: p.issue.number, requestedBy, usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now, supersededAt: now },
    }),
    d.db.fundingIntent.create({
      data: {
        id, repoId, issueNumber: p.issue.number, requestedBy,
        token: tok.address, amount: cmd.amount.toString(), durationDays: cmd.days, commentId,
        expiresAt: new Date(now.getTime() + 24 * 3600 * 1000),
      },
    }),
  ]);
  return 'intent-created';
}

async function handleDispute(
  d: CommandDeps, p: IssueCommentPayload, _inst: bigint, reply: (b: string) => Promise<bigint>, reason: string,
): Promise<string> {
  const bounty = await d.db.bounty.findFirst({
    where: { repoId: BigInt(p.repository.id), issueNumber: p.issue.number },
    orderBy: { createdAt: 'desc' },
    include: { prs: { include: { pr: true } } },
  });
  if (!bounty) return await reply('There is no bounty on this issue.'), 'rejected:no-bounty';
  const uid = BigInt(p.comment.user.id);
  const prAuthor = bounty.prs.some((l) => l.pr.authorGithubId === uid);
  if (bounty.maintainerGithubId !== uid && !prAuthor) {
    return await reply('Only the maintainer or an author of a linked PR can open a dispute.'), 'denied';
  }
  await d.db.dispute.create({
    data: { bountyId: bounty.id, openedByGithubId: uid, openedByLogin: p.comment.user.login, reason: reason.slice(0, 2000), evidence: {}, status: DisputeStatus.REQUESTED },
  });
  await d.db.auditLog.create({ data: { actor: `github:${uid}`, action: 'dispute.requested', target: `bounty:${bounty.id}`, data: {} } });
  await reply(`Dispute recorded. A human will review this within ${DISPUTE_REVIEW_HOURS} hours.`);
  return 'dispute-requested';
}

const STATUS_LABEL: Record<BountyStatus, string> = {
  OPEN: 'open',
  DISPUTED: 'disputed',
  RELEASED: 'paid out',
  REFUNDED: 'refunded to the maintainer',
  RESOLVED: 'resolved by an arbiter',
};
const PAYOUT_LABEL: Record<PayoutStatus, string> = {
  PENDING_WALLET: 'waiting for the winner to link a wallet',
  QUEUED: 'queued',
  SUBMITTED: 'submitted, waiting for confirmation',
  CONFIRMED: 'paid',
  FAILED: 'failed, retrying',
  AWAITING_MAINTAINER: 'waiting for the maintainer to sign',
};
export const STATUS_COOLDOWN_MS = 5 * 60_000;
const STATUS_ACTION = 'command.status';
const utc = (t: Date) => `${t.toISOString().replace('T', ' ').slice(0, 16)} UTC`;

/**
 * `/bounty status` (#93): anyone may ask, on an issue. One reply per issue per cooldown, tracked in
 * the audit log so it holds across workers and restarts; requests inside the cooldown get no reply,
 * since a reply would be the very noise the limit prevents.
 */
async function handleStatus(d: CommandDeps, p: IssueCommentPayload, reply: (b: string) => Promise<bigint>): Promise<string> {
  if (p.issue.pull_request) return await reply('`/bounty status` works on the bountied issue, not on a pull request.'), 'rejected:pr';
  const now = (d.now ?? (() => new Date()))();
  const repoId = BigInt(p.repository.id);
  const target = `issue:${repoId}#${p.issue.number}`;
  const recent = await d.db.auditLog.findFirst({
    where: { action: STATUS_ACTION, target, createdAt: { gt: new Date(now.getTime() - (d.statusCooldownMs ?? STATUS_COOLDOWN_MS)) } },
  });
  if (recent) return 'rate_limited:status';
  await d.db.auditLog.create({ data: { actor: `github:${p.comment.user.id}`, action: STATUS_ACTION, target, data: {}, createdAt: now } });

  const bounty = await d.db.bounty.findFirst({
    where: { repoId, issueNumber: p.issue.number },
    orderBy: { createdAt: 'desc' },
    include: { prs: { include: { pr: true } }, payouts: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  if (!bounty) {
    const pending = await d.db.fundingIntent.findFirst({
      where: { repoId, issueNumber: p.issue.number, usedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    const note = pending ? ` A funding link was requested and is valid until ${utc(pending.expiresAt)}.` : '';
    return await reply(`There is no bounty on this issue.${note}`), 'status:none';
  }

  const symbol = (Object.entries(d.tokens).find(([, t]) => t.address === bounty.token)?.[0]) ?? `${bounty.token.slice(0, 4)}…`;
  const prs = [...bounty.prs]
    .sort((a, b) => a.pr.number - b.pr.number)
    .map((l) => `#${l.pr.number} by @${l.pr.authorLogin} (${l.pr.state.toLowerCase()})`);
  const payout = bounty.payouts[0];
  const lines = [
    `**Bounty: ${fromBaseUnits(BigInt(bounty.amount.toString()), 7, 2)} ${symbol}**, ${STATUS_LABEL[bounty.status]}.`,
    '',
    `- Deadline: ${utc(bounty.deadline)}`,
    `- Linked pull requests: ${prs.length ? prs.join(', ') : 'none yet'}`,
    `- Payout: ${payout ? `${PAYOUT_LABEL[payout.status]} (PR #${payout.prNumber})` : 'none yet'}`,
    '',
    `[View the bounty](${d.webUrl}/b/${bounty.id})`,
  ];
  return await reply(lines.join('\n')), 'status';
}
