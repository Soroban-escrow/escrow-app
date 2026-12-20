import { StrKey } from '@stellar/stellar-sdk';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { contractErrorName } from '../chain/errors.js';
import type { Db } from '../db.js';
import { chainError, err, type Authed } from './http.js';
import { mutationLimit } from './limits.js';

/** What the funding routes need from the chain; the real one is createChain(). */
export interface FundingChain {
  buildFundTx(p: { maintainer: string; repoId: bigint; issue: bigint; token: string; amount: bigint; deadline: bigint; relayerAllowed: boolean }): Promise<string>;
  buildReleaseTx(maintainer: string, bountyId: bigint, winner: string): Promise<string>;
  buildRefundTx(maintainer: string, bountyId: bigint): Promise<string>;
  buildClaimTx?(winner: string, bountyId: bigint): Promise<string>;
  submitSigned(xdr: string, expectedSource?: string): Promise<string>;
  getBounty(id: bigint): Promise<{ status: string }>;
}

export interface FundingDeps {
  db: Db;
  chain: FundingChain;
  now?: () => Date;
  log?: (msg: string, extra?: unknown) => void;
}

export const intentBuildSchema = z.object({ address: z.string(), relayerAllowed: z.boolean() });
export const txSubmitSchema = z.object({ xdr: z.string().min(10).max(20_000), address: z.string().optional(), intentId: z.string().optional() });

export function registerFunding(app: FastifyInstance, d: FundingDeps, authed: (mutating: boolean) => object) {
  const now = () => (d.now ?? (() => new Date()))();
  const limit = mutationLimit(20);

  const state = (i: { expiresAt: Date; usedAt: Date | null }) => (i.usedAt ? 'used' : i.expiresAt <= now() ? 'expired' : 'open');

  app.get('/intents/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^[\w-]{10,64}$/.test(id)) return err(reply, 404, 'not_found', 'funding link not found');
    const i = await d.db.fundingIntent.findUnique({ where: { id } });
    if (!i) return err(reply, 404, 'not_found', 'funding link not found');
    const repo = await d.db.repo.findUnique({ where: { id: i.repoId } });
    const funded = i.usedAt ? await d.db.bounty.findFirst({ where: { repoId: i.repoId, issueNumber: i.issueNumber }, orderBy: { id: 'desc' } }) : null;
    return {
      state: state(i), repo: repo?.fullName ?? null, issueNumber: i.issueNumber, token: i.token, amount: i.amount.toString(),
      durationDays: i.durationDays, expiresAt: i.expiresAt, bountyId: funded ? funded.id.toString() : null,
    };
  });

  app.post('/intents/:id/build', { ...authed(true), ...limit }, async (req, reply) => {
    const u = (req as Authed).user!;
    const body = intentBuildSchema.safeParse(req.body);
    if (!body.success || !StrKey.isValidEd25519PublicKey(body.data.address)) return err(reply, 400, 'bad_request', 'a valid address and relayerAllowed are required');
    const i = await d.db.fundingIntent.findUnique({ where: { id: (req.params as { id: string }).id } });
    if (!i) return err(reply, 404, 'not_found', 'funding link not found');
    if (state(i) !== 'open') return err(reply, 410, `intent_${state(i)}`, `this funding link is ${state(i)}`);
    // only the GitHub user who typed /bounty may fund through this link
    if (i.requestedBy !== u.githubId) return err(reply, 403, 'not_requester', 'this link belongs to another GitHub user');
    try {
      const deadline = BigInt(Math.floor(now().getTime() / 1000) + i.durationDays * 86400 + 60);
      const xdr = await d.chain.buildFundTx({
        maintainer: body.data.address, repoId: i.repoId, issue: BigInt(i.issueNumber), token: i.token,
        amount: BigInt(i.amount.toString()), deadline, relayerAllowed: body.data.relayerAllowed,
      });
      return { xdr };
    } catch (e) { return chainError(reply, e); }
  });

  /** Relays a signed single-operation contract call. Never trusts client claims about the result. */
  app.post('/tx/submit', { ...authed(true), ...limit }, async (req, reply) => {
    const body = txSubmitSchema.safeParse(req.body);
    if (!body.success) return err(reply, 400, 'bad_request', 'xdr required');
    // The client tells us which funding link it signed for. Only the link's owner can bind a
    // submission to it; otherwise a stray intentId could attribute someone else's bounty to them.
    let intent: { id: string } | undefined;
    if (body.data.intentId) {
      const i = await d.db.fundingIntent.findUnique({ where: { id: body.data.intentId }, select: { id: true, requestedBy: true, expiresAt: true, usedAt: true } });
      if (!i || i.requestedBy !== (req as Authed).user!.githubId || state(i) !== 'open') {
        return err(reply, 403, 'not_requester', 'this link belongs to another GitHub user');
      }
      intent = { id: i.id };
    }
    let hash: string;
    try { hash = await d.chain.submitSigned(body.data.xdr, body.data.address); }
    catch (e) {
      // Raw RPC text can expose node internals, so it is logged server-side only. The client gets a stable code.
      const raw = e instanceof Error ? e.message : String(e);
      req.log.warn({ rawError: raw }, 'transaction submit rejected');
      const name = contractErrorName(raw);
      return name
        ? err(reply, 422, `contract_${name}`, `The contract rejected this: ${name}`)
        : err(reply, 422, 'submit_rejected', 'The network rejected this transaction.');
    }
    // Bind after the chain accepts the tx. Best effort: the indexer falls back to a fuzzy match
    // (with a warning) if the binding is missing. Never fail a successful submission over this.
    if (intent) {
      try {
        await d.db.fundingSubmission.upsert({
          where: { txHash: hash },
          create: { intentId: intent.id, txHash: hash },
          update: { intentId: intent.id },
        });
      } catch (e) { d.log?.('funding submission binding failed', e instanceof Error ? e.message : String(e)); }
    }
    return { hash };
  });

  // ---- maintainer self-release and refund ----
  async function maintainerBounty(req: FastifyRequest, reply: FastifyReply) {
    const id = (req.params as { id: string }).id;
    if (!/^\d{1,18}$/.test(id)) return void err(reply, 404, 'not_found', 'bounty not found');
    const b = await d.db.bounty.findUnique({ where: { id: BigInt(id) } });
    if (!b) return void err(reply, 404, 'not_found', 'bounty not found');
    const u = (req as Authed).user!;
    if (!u.wallet || u.wallet !== b.maintainer) return void err(reply, 403, 'not_maintainer', 'only the maintainer wallet can do this');
    return b;
  }

  app.post('/bounties/:id/release/build', { ...authed(true), ...limit }, async (req, reply) => {
    const b = await maintainerBounty(req, reply);
    if (!b) return reply;
    const payout = await d.db.payout.findUnique({ where: { idempotencyKey: `release:${b.id}` } });
    if (!payout || payout.status !== 'AWAITING_MAINTAINER' || !payout.winnerAddress) return err(reply, 409, 'nothing_to_release', 'no payout is waiting for your signature');
    try {
      const chain = await d.chain.getBounty(b.id); // never trust the DB for money decisions
      if (chain.status !== 'Open') return err(reply, 409, 'not_open', `bounty is ${chain.status}`);
      return { xdr: await d.chain.buildReleaseTx(b.maintainer, b.id, payout.winnerAddress), winner: payout.winnerAddress };
    } catch (e) { return chainError(reply, e); }
  });

  app.post('/bounties/:id/refund/build', { ...authed(true), ...limit }, async (req, reply) => {
    const b = await maintainerBounty(req, reply);
    if (!b) return reply;
    try {
      const chain = await d.chain.getBounty(b.id);
      if (chain.status !== 'Open') return err(reply, 409, 'not_open', `bounty is ${chain.status}`);
      return { xdr: await d.chain.buildRefundTx(b.maintainer, b.id) }; // the contract enforces deadline + grace
    } catch (e) { return chainError(reply, e); }
  });

  app.post('/bounties/:id/claim/build', { ...authed(true), ...limit }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^\d{1,18}$/.test(id)) return err(reply, 404, 'not_found', 'bounty not found');
    const b = await d.db.bounty.findUnique({ where: { id: BigInt(id) } });
    if (!b) return err(reply, 404, 'not_found', 'bounty not found');
    const u = (req as Authed).user!;
    if (!u.wallet || !b.winnerAddress || u.wallet !== b.winnerAddress) {
      return err(reply, 403, 'not_winner', 'only the winning contributor wallet can claim this payout');
    }
    if (!d.chain.buildClaimTx) {
      return err(reply, 501, 'not_supported', 'claim transaction builder is not configured');
    }
    try {
      return { xdr: await d.chain.buildClaimTx(u.wallet, b.id), winner: u.wallet };
    } catch (e) { return chainError(reply, e); }
  });
}
