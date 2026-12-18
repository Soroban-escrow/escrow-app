import { describe, expect, it } from 'vitest';
import { contractErrorName } from '../src/chain/errors.js';
import { assertRpcNetworkPassphrase } from '../src/chain/client.js';

describe('contractErrorName', () => {
  it('maps contract error numbers', () => {
    expect(contractErrorName('HostError: Error(Contract, #11)')).toBe('InvalidStatus');
    expect(contractErrorName('Error(Contract, #17)')).toBe('RelayerNotAllowed');
    expect(contractErrorName('Error(Contract, #99)')).toBeUndefined();
    expect(contractErrorName('boom')).toBeUndefined();
  });
});

describe('RPC network validation', () => {
  it('accepts a matching passphrase', async () => {
    await expect(assertRpcNetworkPassphrase({ getNetwork: async () => ({ passphrase: 'test' }) }, 'test')).resolves.toBeUndefined();
  });

  it('fails fast when the configured passphrase differs', async () => {
    await expect(assertRpcNetworkPassphrase({ getNetwork: async () => ({ passphrase: 'mainnet' }) }, 'test'))
      .rejects.toThrow(/passphrase mismatch/);
  });
});
