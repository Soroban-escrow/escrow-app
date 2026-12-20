import { fromBaseUnits } from '@skillescrow/shared';
import type { Db } from '../db.js';

/** Edits an existing issue comment. The real one is the GitHub App client; tests use a fake. */
export interface CommentEditor {
  updateComment(installationId: bigint, repoFullName: string, commentId: bigint, body: string): Promise<void>;
}

export interface IntentCommentDeps {
  db: Db;
  gh: CommentEditor;
  webUrl: string;
  /** Token contract address -> display symbol (USDC, XLM). */
  symbolFor: (token: string) => string;
  now?: () => Date;
  log?: (msg: string, extra?: unknown) => void;
  /** Comments edited per pass, so a backlog cannot burst the GitHub API. */
  batchSize?: number;
}

export type IntentCommentState = 'funded' | 'expired' | 'superseded' | 'gone';

/** Same usage the /bounty command prints, so the expired comment says how to start over. */
const START_OVER = 'comment `/bounty <amount> [USDC|XLM] [days]d` on this issue to request a new funding link';

interface IntentForComment {
  amount: { toString(): string };
  token: string;
  durationDays: number;
  expiresAt: Date;
}

const headline = (i: IntentForComment, symbolFor: (t: string) => string) =>
  `${fromBaseUnits(BigInt(i.amount.toString()), 7, 2)} ${symbolFor(i.token)}`;

/** Comment text once the link was used to fund the bounty. The link itself is removed. */
export function fundedIntentComment(i: IntentForComment, symbolFor: (t: string) => string, bountyUrl: string | null): string {
  return `**Bounty funded: ${headline(i, symbolFor)}**, open for ${i.durationDays} days.\n\n` +
    `This funding link has been used${bountyUrl ? `. [View the bounty](${bountyUrl})` : ''}.`;
}

/** Comment text once the link expired unused. */
export function expiredIntentComment(i: IntentForComment, symbolFor: (t: string) => string): string {
  return `~~Bounty requested: ${headline(i, symbolFor)}~~\n\n` +
    `This funding link expired on ${i.expiresAt.toISOString().replace('T', ' ').slice(0, 16)} UTC without being used. ` +
    `To start over, ${START_OVER}.`;
}

/** Comment text once a newer /bounty from the same requester replaced the link (#92). */
export function supersededIntentComment(i: IntentForComment, symbolFor: (t: string) => string): string {
  return `~~Bounty requested: ${headline(i, symbolFor)}~~\n\n` +
    'This funding link was replaced by a newer `/bounty` request on this issue and can no longer be used.';
}

/**
 * Rewrites the "fund this bounty" comment of every funding link that was used, expired or
 * superseded since the last pass (#91), so a dead link never stays clickable on GitHub.
 *
 * Each comment is edited once per state: the new state is stored only after GitHub accepted the edit, so a
 * failed edit is retried on the next pass. A comment that no longer exists (404/410) is marked
 * `gone` instead of being retried forever. One failure never stops the rest of the pass.
 */
export async function syncFundingIntentComments(d: IntentCommentDeps): Promise<string[]> {
  const now = (d.now ?? (() => new Date()))();
  const log = d.log ?? (() => {});
  const due = await d.db.fundingIntent.findMany({
    where: {
      OR: [
        { commentState: null, OR: [{ usedAt: { not: null } }, { expiresAt: { lte: now } }] },
        // Funding can still land after the link expired or was replaced (a transaction signed in
        // time, or direct on-chain funding the indexer attributes to it): correct the comment.
        { usedAt: { not: null }, commentState: { in: ['expired', 'superseded'] } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: d.batchSize ?? 50,
  });
  if (due.length === 0) return [];

  const repos = new Map(
    (await d.db.repo.findMany({ where: { id: { in: [...new Set(due.map((i) => i.repoId))] } } })).map((r) => [r.id, r]),
  );
  const done: string[] = [];
  for (const i of due) {
    const repo = repos.get(i.repoId);
    let state: IntentCommentState;
    let body: string;
    if (i.usedAt) {
      // A used link always reads "funded", even if it was superseded first: the funds did arrive.
      const bounty = await d.db.bounty.findFirst({ where: { repoId: i.repoId, issueNumber: i.issueNumber }, orderBy: { id: 'desc' }, select: { id: true } });
      state = 'funded';
      body = fundedIntentComment(i, d.symbolFor, bounty ? `${d.webUrl}/b/${bounty.id}` : null);
    } else if (i.supersededAt) {
      state = 'superseded';
      body = supersededIntentComment(i, d.symbolFor);
    } else {
      state = 'expired';
      body = expiredIntentComment(i, d.symbolFor);
    }

    try {
      if (!repo) throw Object.assign(new Error('repository is no longer tracked'), { status: 404 });
      await d.gh.updateComment(repo.installationId, repo.fullName, i.commentId, body);
    } catch (e) {
      const status = (e as { status?: unknown }).status;
      if (status === 404 || status === 410) {
        state = 'gone';
      } else {
        log('funding comment update failed; will retry', { intentId: i.id, error: e instanceof Error ? e.message : String(e) });
        continue;
      }
    }
    // Conditional: a concurrent pass that already moved this intent on is not overwritten.
    await d.db.fundingIntent.updateMany({ where: { id: i.id, commentState: i.commentState }, data: { commentState: state } });
    done.push(`${state}:${i.id}`);
  }
  return done;
}
