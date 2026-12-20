import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EarningsList, FundedList, ListSection, loadList, type Earning, type Funded, type ListState } from './account-lists';

const tokens = [{ address: 'CUSD', symbol: 'USDC', decimals: 7 }];
const funded: Funded = { id: '1', issueTitle: 'Bounty one', amount: '500000000', token: 'CUSD', status: 'OPEN', deadline: new Date().toISOString() };
const earning: Earning = { id: 'e1', status: 'PAID', prNumber: 7, txHash: 'abc', bounty: { issueTitle: 'Paid bounty', amount: '100000000', token: 'CUSD', feeBps: 250 } };
const noop = () => {};
const fundedHtml = (state: ListState<Funded>) => renderToStaticMarkup(<FundedList state={state} tokens={tokens} busy={false} onRetry={noop} onAction={noop} />);
const earningsHtml = (state: ListState<Earning>) => renderToStaticMarkup(<EarningsList state={state} tokens={tokens} onRetry={noop} />);

describe('loadList with a failing API (#276)', () => {
  it('reports an error status as a failure, not an empty list', async () => {
    expect(await loadList('/api/me/funded', vi.fn(async () => new Response('{}', { status: 503 })) as unknown as typeof fetch)).toEqual({ kind: 'error' });
  });

  it('reports a network error as a failure', async () => {
    expect(await loadList('/api/me/funded', vi.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch)).toEqual({ kind: 'error' });
  });

  it('reports a body that is not a list as a failure', async () => {
    expect(await loadList('/api/me/earnings', vi.fn(async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch)).toEqual({ kind: 'error' });
    expect(await loadList('/api/me/earnings', vi.fn(async () => Response.json({ error: 'x' })) as unknown as typeof fetch)).toEqual({ kind: 'error' });
  });

  it('returns the items, including an empty list, when the API answers', async () => {
    expect(await loadList('/api/me/funded', vi.fn(async () => Response.json([])) as unknown as typeof fetch)).toEqual({ kind: 'ok', items: [] });
    expect(await loadList('/api/me/funded', vi.fn(async () => Response.json([funded])) as unknown as typeof fetch)).toEqual({ kind: 'ok', items: [funded] });
  });
});

describe('Account lists distinguish loading, empty and failed (#276)', () => {
  it('shows a loading notice, not an empty message, while loading', () => {
    const html = fundedHtml({ kind: 'loading' });
    expect(html).toContain('Loading funded bounties');
    expect(html).not.toContain('Nothing funded');
  });

  it('shows the empty message only for a loaded empty list', () => {
    expect(fundedHtml({ kind: 'ok', items: [] })).toContain('Nothing funded from this wallet yet.');
    expect(earningsHtml({ kind: 'ok', items: [] })).toContain('No contributor payouts yet.');
  });

  it('shows an error with a retry button when loading failed', () => {
    for (const html of [fundedHtml({ kind: 'error' }), earningsHtml({ kind: 'error' })]) {
      expect(html).toContain('role="alert"');
      expect(html).toContain('Could not load your');
      expect(html).toMatch(/<button[^>]*>Retry<\/button>/);
      expect(html).not.toContain('Nothing funded');
      expect(html).not.toContain('No contributor payouts');
    }
  });

  it('retries by calling onRetry', () => {
    const onRetry = vi.fn();
    const panel = ListSection({ state: { kind: 'error' }, what: 'funded bounties', empty: '', onRetry, children: () => null }) as ReactElement<{ children: ReactElement<{ onClick: () => void }>[] }>;
    const button = panel.props.children.find((c) => c.type === 'button');
    button!.props.onClick();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('renders loaded items', () => {
    expect(fundedHtml({ kind: 'ok', items: [funded] })).toContain('Bounty one');
    const html = earningsHtml({ kind: 'ok', items: [earning] });
    expect(html).toContain('Paid bounty');
    expect(html).toContain('View payout transaction');
  });
});

describe('Earnings show why a payout waits on the wallet (#315)', () => {
  const reason = 'Your wallet has no USDC trustline, so it cannot receive a USDC payout. Add a USDC trustline to it.';

  it('shows the reason on a PENDING_WALLET payout', () => {
    const html = earningsHtml({ kind: 'ok', items: [{ ...earning, status: 'PENDING_WALLET', txHash: null, lastError: reason }] });
    expect(html).toContain('no USDC trustline');
  });

  it('does not show internal errors of payouts in other states', () => {
    const html = earningsHtml({ kind: 'ok', items: [{ ...earning, status: 'FAILED', lastError: 'gave up after 12 attempts: rpc timeout' }] });
    expect(html).not.toContain('rpc timeout');
  });
});
