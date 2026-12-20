import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AdminActionResult } from './action-result';

describe('AdminActionResult (#282)', () => {
  it('renders the transaction hash link and copy button', () => {
    const html = renderToStaticMarkup(<AdminActionResult ok text="Dispute opened on chain." hash="abc123def456abc123def456" />);
    expect(html).toContain('Dispute opened on chain.');
    expect(html).toContain('View transaction');
    expect(html).toContain('stellar.expert/explorer/testnet/tx/abc123def456abc123def456');
    expect(html).toContain('Copy transaction hash');
    expect(html).toContain('abc123de');
  });

  it('renders plain message when no hash is present', () => {
    const html = renderToStaticMarkup(<AdminActionResult ok={false} text="Something went wrong." />);
    expect(html).toContain('Something went wrong.');
    expect(html).not.toContain('View transaction');
  });
});
