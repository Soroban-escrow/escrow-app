import { describe, expect, it } from 'vitest';
import { collectIndexerLagMetrics, validMetricsToken } from './metrics.js';

describe('indexer lag gauge', () => {
  it('measures the persisted ledger and leaves lag unknown before the first page', async () => {
    let cursor: { ledger: number } | null = { ledger: 100 };
    const db = { indexerCursor: { findUnique: async () => cursor } };
    expect(await collectIndexerLagMetrics(db as never, async () => 125)).toContain('indexer_lag_ledgers 25\n');
    cursor = null;
    expect(await collectIndexerLagMetrics(db as never, async () => 125)).not.toMatch(/indexer_lag_ledgers \d/);
  });

  it('requires the exact metrics bearer token', () => {
    expect(validMetricsToken('a'.repeat(16), `Bearer ${'a'.repeat(16)}`)).toBe(true);
    expect(validMetricsToken('a'.repeat(16), `Bearer ${'b'.repeat(16)}`)).toBe(false);
  });
});
