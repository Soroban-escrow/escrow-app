import { createHash, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db.js';
import { CURSOR_ID } from '../indexer/indexer.js';

export function validMetricsToken(expected: string, authorization: string | undefined): boolean {
  if (!authorization?.startsWith('Bearer ')) return false;
  const supplied = authorization.slice(7);
  const left = createHash('sha256').update(expected).digest();
  const right = createHash('sha256').update(supplied).digest();
  return timingSafeEqual(left, right);
}

/** The cursor is absent before the first indexer page; omit lag rather than reporting zero. */
export async function collectIndexerLagMetrics(db: Pick<Db, 'indexerCursor'>, latestLedger: () => Promise<number>): Promise<string> {
  const [cursor, tip] = await Promise.all([
    db.indexerCursor.findUnique({ where: { id: CURSOR_ID } }),
    latestLedger(),
  ]);
  if (!Number.isSafeInteger(tip) || tip < 0) throw new Error('invalid latest ledger');
  const lag = cursor ? `indexer_lag_ledgers ${Math.max(0, tip - cursor.ledger)}\n` : '';
  return `# HELP indexer_lag_ledgers Current Stellar ledger tip minus the persisted indexer ledger.\n# TYPE indexer_lag_ledgers gauge\n${lag}`;
}
