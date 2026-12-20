import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

function makeStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

describe('WalletSelector (#283)', () => {
  beforeEach(() => {
    vi.resetModules();
    (globalThis as { window?: unknown }).window = { localStorage: makeStorage() };
  });

  it('renders a selector with registered adapters and remembers the choice', async () => {
    const { registerWalletAdapter } = await import('../lib/wallet');
    registerWalletAdapter({ id: 'fake', name: 'Fake Wallet', connect: async () => 'G', signMessage: async () => 'm', signTransaction: async () => 'x' });
    registerWalletAdapter({ id: 'fake2', name: 'Second Wallet', connect: async () => 'G2', signMessage: async () => 'm2', signTransaction: async () => 'x2' });
    const { WalletSelector } = await import('./WalletSelector');
    const html = renderToStaticMarkup(<WalletSelector />);
    expect(html).toContain('aria-label="Wallet"');
    expect(html).toContain('Fake Wallet');
    expect(html).toContain('Second Wallet');

    const { selectWallet } = await import('../lib/wallet');
    selectWallet('fake2');
    expect((globalThis as { window: { localStorage: { getItem: (k: string) => string | null } } }).window.localStorage.getItem('skillescrow.wallet')).toBe('fake2');
  });

  it('renders the built-in adapters', async () => {
    vi.resetModules();
    (globalThis as { window?: unknown }).window = { localStorage: makeStorage() };
    const { WalletSelector } = await import('./WalletSelector');
    const html = renderToStaticMarkup(<WalletSelector />);
    expect(html).toContain('Freighter');
    expect(html).toContain('xBull');
  });
});
