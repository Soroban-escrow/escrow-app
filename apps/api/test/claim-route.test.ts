import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerFunding, type FundingChain } from '../src/routes/funding.js';

describe('POST /bounties/:id/claim/build (#307)', () => {
  const WINNER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
  const OTHER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB222';

  function buildApp(wallet: string | null) {
    const app = Fastify();
    const buildClaimTx = vi.fn().mockResolvedValue('CLAIM_XDR');
    const db = {
      bounty: {
        findUnique: vi.fn().mockResolvedValue({
          id: 42n,
          maintainer: OTHER,
          winnerAddress: WINNER,
          status: 'RELEASED',
        }),
      },
    } as any;
    const chain: FundingChain = {
      buildFundTx: vi.fn(),
      buildReleaseTx: vi.fn(),
      buildRefundTx: vi.fn(),
      buildClaimTx,
      submitSigned: vi.fn(),
      getBounty: vi.fn(),
    };
    const authed = () => ({
      preHandler: async (req: any) => {
        req.user = { id: 'u1', githubId: 1n, wallet };
      },
    });
    registerFunding(app, { db, chain }, authed);
    return { app, buildClaimTx };
  }

  it('builds a claim transaction for the winning contributor wallet', async () => {
    const { app, buildClaimTx } = buildApp(WINNER);
    const res = await app.inject({ method: 'POST', url: '/bounties/42/claim/build', payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ xdr: 'CLAIM_XDR', winner: WINNER });
    expect(buildClaimTx).toHaveBeenCalledWith(WINNER, 42n);
  });

  it('rejects a wallet that is not the winner with 403 not_winner', async () => {
    const { app, buildClaimTx } = buildApp(OTHER);
    const res = await app.inject({ method: 'POST', url: '/bounties/42/claim/build', payload: {} });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('not_winner');
    expect(buildClaimTx).not.toHaveBeenCalled();
  });
});
