import { DisputeStatus } from '@prisma/client';
import { StrKey } from '@stellar/stellar-sdk';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db.js';
import type { WebhookDeadLetters } from '../worker/queue.js';
import { DISPUTE_REVIEW_HOURS } from '../disputes.js';
import { chainError, err, ser, type Authed } from './http.js';
import { mutationLimit } from './limits.js';
import { notifyDisputeRejected, type IssueCommenter } from '../github/sync.js';

export interface AdminChain {
  buildOpenDisputeTx(arbiter: string, bountyId: bigint): Promise<string>;
  buildResolveTx(arbiter: string, bountyId: bigint, winner: string | undefined, winnerBps: number): Promise<string>;
}
export interface AdminDeps {
  db: Db;
  chain: AdminChain;
  now?: () => Date;
  /** Posts an admin decision back to the GitHub issue. Failures are logged and retried by the worker. */
  commenter?: IssueCommenter;
  log?: (msg: string, extra?: unknown) => void;
  /** GitHub user ids with admin rights, derived from current config on every request. */
  adminGithubIds: bigint[];
  /** Hours before a dispute counts as overdue. Defaults to DISPUTE_REVIEW_HOURS; returned by /admin/status for the UI label. */
  disputeReviewHours?: number;
  /** Webhook jobs that exhausted their retries (#317). Without it the routes answer 503. */
  webhooks?: WebhookDeadLetters;
}

export const arbiterAddressSchema = z.object({ arbiterAddress: z.string().refine((a) => StrKey.isValidEd25519PublicKey(a)) });
export const disputeResolveSchema = z.object({
  arbiterAddress: z.string().refine((a) => StrKey.isValidEd25519PublicKey(a)),
  winner: z.string().refine((a) => StrKey.isValidEd25519PublicKey(a)).optional(),
  winnerBps: z.number().int().min(0).max(10_000),
  note: z.string().max(1000).default(''),
});
export const disputeRejectSchema = z.object({ note: z.string().min(1).max(1000) });
export const PAYOUT_STATUSES = ['FAILED', 'PENDING_WALLET', 'AWAITING_MAINTAINER', 'QUEUED', 'SUBMITTED', 'CONFIRMED'] as const;
export const payoutQuerySchema = z.object({ status: z.enum(PAYOUT_STATUSES).default('FAILED') });
export const failedWebhooksQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) });
/** GitHub delivery ids are GUIDs; anything else cannot be a job id we created. */
const deliveryIdOk = (id: string) => /^[A-Za-z0-9-]{1,100}$/.test(id);

export function registerAdmin(app: FastifyInstance, d: AdminDeps, authed: (mutating: boolean) => object) {
  const now = () => (d.now ?? (() => new Date()))();
  const reviewHours = d.disputeReviewHours ?? DISPUTE_REVIEW_HOURS;
  /** Admin rights are checked server-side on every route; the flag follows config, not the client. */
  const adminOnly = (mutating: boolean) => (mutating ? { ...authed(mutating), ...mutationLimit(30) } : authed(mutating));
  const guard = async (req: FastifyRequest, reply: FastifyReply) => {
    const githubId = (req as Authed).user?.githubId;
    if (githubId && d.adminGithubIds.includes(githubId)) return true;
    err(reply, 403, 'forbidden', 'admins only');
    return false;
  };
  const audit = (req: FastifyRequest, action: string, target: string, data: object) =>
    d.db.auditLog.create({ data: { actor: `admin:${(req as Authed).user!.githubId}`, action, target, data } });

  app.get('/admin/disputes', adminOnly(false), async (req, reply) => {
    if (!(await guard(req, reply))) return reply;
    const rows = await d.db.dispute.findMany({
      where: { status: { in: [DisputeStatus.REQUESTED, DisputeStatus.OPENED_ONCHAIN] } }, orderBy: { createdAt: 'asc' },
      include: { bounty: { include: { prs: { include: { pr: { include: { reviews: { take: 1, orderBy: { createdAt: 'desc' } } } } } }, payouts: true, repo: { select: { fullName: true } } } } },
    });
    return ser(rows.map((r) => ({ ...r, bounty: { ...r.bounty, prs: r.bounty.prs.map((l) => l.pr) }, overdue: now().getTime() - r.createdAt.getTime() > reviewHours * 3600e3 })));
  });

  const idOk = (id: string) => /^[a-z0-9]{10,40}$/.test(id);
  async function load(req: FastifyRequest, reply: FastifyReply) {
    const id = (req.params as { id: string }).id;
    if (!idOk(id)) return void err(reply, 404, 'not_found', 'dispute not found');
    const x = await d.db.dispute.findUnique({ where: { id } });
    return x ?? void err(reply, 404, 'not_found', 'dispute not found');
  }
  app.post('/admin/disputes/:id/open-onchain', adminOnly(true), async (req, reply) => {
    if (!(await guard(req, reply))) return reply;
    const x = await load(req, reply); if (!x) return reply;
    const b = arbiterAddressSchema.safeParse(req.body);
    if (!b.success) return err(reply, 400, 'bad_request', 'a valid arbiterAddress is required');
    if (x.status !== DisputeStatus.REQUESTED) return err(reply, 409, 'wrong_state', `dispute is ${x.status}`);
    try {
      const xdr = await d.chain.buildOpenDisputeTx(b.data.arbiterAddress, x.bountyId);
      await audit(req, 'dispute.open_onchain.build', `dispute:${x.id}`, { bounty: String(x.bountyId) });
      return { xdr };
    } catch (e) { return chainError(reply, e instanceof Error ? e : new Error('')); }
  });

  app.post('/admin/disputes/:id/resolve/build', adminOnly(true), async (req, reply) => {
    if (!(await guard(req, reply))) return reply;
    const x = await load(req, reply); if (!x) return reply;
    const b = disputeResolveSchema.safeParse(req.body);
    if (!b.success) return err(reply, 400, 'bad_request', 'arbiterAddress, winnerBps (0-10000) and, when bps > 0, a winner are required');
    if (b.data.winnerBps > 0 && !b.data.winner) return err(reply, 400, 'winner_required', 'a winner address is required when winnerBps > 0');
    if (x.status !== DisputeStatus.OPENED_ONCHAIN) return err(reply, 409, 'wrong_state', `dispute is ${x.status}; open it on chain first`);
    try {
      const xdr = await d.chain.buildResolveTx(b.data.arbiterAddress, x.bountyId, b.data.winnerBps > 0 ? b.data.winner : undefined, b.data.winnerBps);
      // only a proposal: resolutionNote is written by the indexer once the matching resolve lands on chain
      await d.db.dispute.update({
        where: { id: x.id },
        data: { pendingWinner: b.data.winner ?? null, pendingWinnerBps: b.data.winnerBps, pendingNote: b.data.note },
      });
      await audit(req, 'dispute.resolve.build', `dispute:${x.id}`, { winner: b.data.winner ?? null, bps: b.data.winnerBps, note: b.data.note });
      return { xdr };
    } catch (e) { return chainError(reply, e instanceof Error ? e : new Error('')); }
  });

  app.post('/admin/disputes/:id/reject', adminOnly(true), async (req, reply) => {
    if (!(await guard(req, reply))) return reply;
    const x = await load(req, reply); if (!x) return reply;
    const note = disputeRejectSchema.safeParse(req.body);
    if (!note.success) return err(reply, 400, 'bad_request', 'a note is required');
    if (x.status !== DisputeStatus.REQUESTED) return err(reply, 409, 'wrong_state', `dispute is ${x.status}`);
    await d.db.dispute.update({ where: { id: x.id }, data: { status: DisputeStatus.REJECTED, resolutionNote: note.data.note } });
    await audit(req, 'dispute.rejected', `dispute:${x.id}`, { note: note.data.note });
    if (d.commenter) {
      try {
        await notifyDisputeRejected({ db: d.db, commenter: d.commenter, log: d.log }, x.id);
      } catch (e) { d.log?.('dispute rejection notification failed', e instanceof Error ? e.message : String(e)); }
    }
    return { ok: true };
  });

  app.get('/admin/payouts', adminOnly(false), async (req, reply) => {
    if (!(await guard(req, reply))) return reply;
    // safeParse: an unknown status is a client error, not an unhandled ZodError (500)
    const query = payoutQuerySchema.safeParse(req.query);
    if (!query.success) return err(reply, 400, 'bad_request', `status must be one of: ${PAYOUT_STATUSES.join(', ')}`);
    const rows = await d.db.payout.findMany({
      where: { status: query.data.status },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      include: { bounty: { select: { repo: { select: { fullName: true } } } } },
    });
    const authorIds = [...new Set(rows.map((p) => p.winnerGithubId))];
    const users = authorIds.length > 0
      ? await d.db.user.findMany({ where: { githubId: { in: authorIds } }, select: { githubId: true, githubLogin: true } })
      : [];
    const loginById = new Map(users.map((u) => [u.githubId.toString(), u.githubLogin]));
    return ser(rows.map((p) => ({
      ...p,
      authorLogin: loginById.get(p.winnerGithubId.toString()) ?? null,
      repoFullName: p.bounty.repo?.fullName ?? null,
    })));
  });

  /** Only payouts with no submitted transaction can be re-queued; one with a hash must be checked on chain first. */
  app.post('/admin/payouts/:id/retry', adminOnly(true), async (req, reply) => {
    if (!(await guard(req, reply))) return reply;
    const id = (req.params as { id: string }).id;
    const p = idOk(id) ? await d.db.payout.findUnique({ where: { id } }) : null;
    if (!p) return err(reply, 404, 'not_found', 'payout not found');
    if (p.status !== 'FAILED') return err(reply, 409, 'wrong_state', `payout is ${p.status}`);
    if (p.txHash) return err(reply, 409, 'has_tx_hash', 'a transaction was already submitted; verify it on chain instead of retrying');
    await d.db.payout.update({ where: { id }, data: { status: 'QUEUED', attempts: 0, lastError: null } });
    await audit(req, 'payout.retry', `payout:${id}`, {});
    return { ok: true };
  });

  // #317: the dead-letter list. A job lands here only after all its attempts failed; before this, failures were only in logs.
  app.get('/admin/webhooks/failed', adminOnly(false), async (req, reply) => {
    if (!(await guard(req, reply))) return reply;
    if (!d.webhooks) return err(reply, 503, 'queue_unavailable', 'webhook queue is not configured');
    const query = failedWebhooksQuerySchema.safeParse(req.query);
    if (!query.success) return err(reply, 400, 'bad_request', 'limit must be an integer from 1 to 500');
    return d.webhooks.listFailed(query.data.limit);
  });

  /** Re-enqueues a failed delivery under its own job id, with a fresh attempt budget. */
  app.post('/admin/webhooks/failed/:id/retry', adminOnly(true), async (req, reply) => {
    if (!(await guard(req, reply))) return reply;
    if (!d.webhooks) return err(reply, 503, 'queue_unavailable', 'webhook queue is not configured');
    const id = (req.params as { id: string }).id;
    if (!deliveryIdOk(id)) return err(reply, 404, 'not_found', 'failed webhook not found');
    const result = await d.webhooks.retry(id);
    if (result === 'not_found') return err(reply, 404, 'not_found', 'failed webhook not found');
    if (result === 'not_failed') return err(reply, 409, 'wrong_state', 'the job is not in the failed list');
    await audit(req, 'webhook.retry', `webhook:${id}`, {});
    return { ok: true };
  });

  app.get('/admin/status', adminOnly(false), async (req, reply) => {
    if (!(await guard(req, reply))) return reply;
    const [cursor, failed, pending, disputes] = await Promise.all([
      d.db.indexerCursor.findUnique({ where: { id: 'bounty_escrow' } }),
      d.db.payout.count({ where: { status: 'FAILED' } }),
      d.db.payout.count({ where: { status: { in: ['PENDING_WALLET', 'AWAITING_MAINTAINER'] } } }),
      d.db.dispute.count({ where: { status: { in: [DisputeStatus.REQUESTED, DisputeStatus.OPENED_ONCHAIN] } } }),
    ]);
    return { indexerLedger: cursor?.ledger ?? null, indexerUpdatedAt: cursor?.updatedAt ?? null, failedPayouts: failed, waitingPayouts: pending, openDisputes: disputes, disputeReviewHours: reviewHours };
  });
}
