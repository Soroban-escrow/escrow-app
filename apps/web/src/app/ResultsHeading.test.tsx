import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ResultsHeading } from './ResultsHeading';

describe('ResultsHeading (#278)', () => {
  it('renders a live region with role="status" containing the result count', () => {
    const html = renderToStaticMarkup(<ResultsHeading count={5} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('5 results');
  });

  it('uses singular "result" for a count of 1', () => {
    const html = renderToStaticMarkup(<ResultsHeading count={1} />);
    expect(html).toContain('1 result');
    expect(html).not.toContain('1 results');
  });

  it('renders the Bounties heading with tabIndex=-1 for programmatic focus', () => {
    const html = renderToStaticMarkup(<ResultsHeading count={3} />);
    expect(html).toMatch(/<h2[^>]*tabindex="-1"[^>]*>Bounties<\/h2>/i);
  });
});
