import { describe, expect, it } from 'vitest';
import { CURSOR_ID, pollOnce } from './indexer.js';

const toid = (ledger: number) => String(BigInt(ledger) << 32n);

describe('indexer page recovery', () => {
  it('keeps the first page cursor when the next RPC page fails and resumes there', async () => {
    let saved: { cursor: string; ledger: number } | null = null;
    let failSecondPage = true;
    const requested: string[] = [];
    const logs: { lagLedgers: number }[] = [];
    const db = {
      indexerCursor: { findUnique: async () => saved },
      $transaction: async (apply: (tx: unknown) => Promise<void>) => apply({
        indexerCursor: { upsert: async ({ create, update }: { create: { cursor: string; ledger: number }; update: { cursor: string; ledger: number } }) => {
          saved = saved ? update : create;
        } },
      }),
    };
    const server = {
      getEvents: async ({ cursor }: { cursor?: string }) => {
        requested.push(cursor ?? 'start');
        if (cursor === toid(100) && failSecondPage) throw new Error('RPC unavailable');
        return { events: [], cursor: toid(cursor ? 110 : 100), latestLedger: 110 };
      },
    };
    const deps = { db: db as never, server: server as never, contractId: 'C', log: (_: string, extra?: unknown) => {
      if (extra && typeof extra === 'object' && 'lagLedgers' in extra) logs.push(extra as { lagLedgers: number });
    } };
    await expect(pollOnce(deps, 90)).rejects.toThrow('RPC unavailable');
    expect(saved).toMatchObject({ cursor: toid(100), ledger: 100 });
    expect(logs).toMatchObject([{ lagLedgers: 10 }]);
    failSecondPage = false;
    await pollOnce(deps, 90);
    expect(requested).toEqual(['start', toid(100), toid(100)]);
    expect(saved).toMatchObject({ cursor: toid(110), ledger: 110 });
    expect(CURSOR_ID).toBe('bounty_escrow');
  });
});
