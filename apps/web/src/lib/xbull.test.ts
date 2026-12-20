import { afterEach, describe, expect, it, vi } from 'vitest';

const PASSPHRASE = 'Test SDF Network ; September 2015';
const ADDRESS = 'GBULLWALLET';

async function load() {
  vi.resetModules();
  return import('./xbull');
}

describe('xbull adapter (#284)', () => {
  const original = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    (globalThis as { window?: unknown }).window = original;
  });

  it('connects and returns the public key', async () => {
    (globalThis as { window?: unknown }).window = { xBullSDK: { connect: vi.fn().mockResolvedValue(ADDRESS), signTransaction: vi.fn() } };
    const { connect } = await load();
    await expect(connect(PASSPHRASE)).resolves.toBe(ADDRESS);
  });

  it('maps declined access to WalletUxError', async () => {
    (globalThis as { window?: unknown }).window = { xBullSDK: { connect: vi.fn().mockRejectedValue(new Error('denied')), signTransaction: vi.fn() } };
    const { connect } = await load();
    const err = await connect(PASSPHRASE).catch((e: unknown) => e) as Error;
    expect(err.name).toBe('WalletUxError');
    expect(err.message).toBe('xBull access was declined.');
  });

  it('fails clearly when xBull is not installed', async () => {
    (globalThis as { window?: unknown }).window = {};
    const { connect } = await load();
    await expect(connect(PASSPHRASE)).rejects.toThrow('xBull is not installed');
  });

  it('signs transactions and maps decline to WalletUxError', async () => {
    const signTransaction = vi.fn().mockResolvedValue('signed-xdr');
    (globalThis as { window?: unknown }).window = { xBullSDK: { connect: vi.fn(), signTransaction } };
    const { signTx } = await load();
    await expect(signTx('unsigned', ADDRESS, PASSPHRASE)).resolves.toBe('signed-xdr');
    expect(signTransaction).toHaveBeenCalledWith('unsigned', { publicKey: ADDRESS, networkPassphrase: PASSPHRASE, network: PASSPHRASE });

    signTransaction.mockRejectedValueOnce(new Error('rejected'));
    const err = await signTx('unsigned', ADDRESS, PASSPHRASE).catch((e: unknown) => e) as Error;
    expect(err.name).toBe('WalletUxError');
    expect(err.message).toBe('Signing was declined.');
  });

  it('signs messages and reports unsupported message signing', async () => {
    const signMessage = vi.fn().mockResolvedValue('signed-msg');
    (globalThis as { window?: unknown }).window = { xBullSDK: { connect: vi.fn(), signTransaction: vi.fn(), signMessage } };
    const { signLinkMessage } = await load();
    await expect(signLinkMessage('hello', ADDRESS, PASSPHRASE)).resolves.toBe('signed-msg');

    (globalThis as { window?: unknown }).window = { xBullSDK: { connect: vi.fn(), signTransaction: vi.fn() } };
    const { signLinkMessage: noMsg } = await load();
    await expect(noMsg('hello', ADDRESS, PASSPHRASE)).rejects.toThrow('does not support message signing');
  });
});
