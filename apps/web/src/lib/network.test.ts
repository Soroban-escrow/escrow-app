import { afterEach, describe, expect, it, vi } from 'vitest';
import { NetworkConfigError, networkWarnings, resolveNetwork } from '../../network-config.mjs';
import { explorerTxUrl, horizonAccountPath, networkLabel, networkPassphrase, stellarNetwork } from './network';

afterEach(() => vi.unstubAllEnvs());

describe('resolveNetwork (#274)', () => {
  it('defaults everything to testnet', () => {
    expect(resolveNetwork({})).toEqual({
      name: 'testnet',
      label: 'testnet',
      passphrase: 'Test SDF Network ; September 2015',
      horizonUrl: 'https://horizon-testnet.stellar.org',
      explorerTxTemplate: 'https://stellar.expert/explorer/testnet/tx/{hash}',
    });
  });

  it('selects all defaults from NEXT_PUBLIC_STELLAR_NETWORK alone', () => {
    const pub = resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'public' });
    expect(pub.passphrase).toBe('Public Global Stellar Network ; September 2015');
    expect(pub.horizonUrl).toBe('https://horizon.stellar.org');
    expect(pub.explorerTxTemplate).toContain('/explorer/public/');
    expect(resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'mainnet' }).name).toBe('public');
    expect(resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'futurenet' }).horizonUrl).toBe('https://horizon-futurenet.stellar.org');
    expect(resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'local' }).passphrase).toBe('Standalone Network ; February 2017');
  });

  it('infers the network from a known passphrase when no network is named', () => {
    expect(resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: 'Public Global Stellar Network ; September 2015' }).name).toBe('public');
  });

  it('accepts explicit overrides that agree with the network', () => {
    const n = resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'testnet', NEXT_PUBLIC_HORIZON_URL: 'https://horizon.example.org/', NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE: 'https://explorer.example/tx/{hash}' });
    expect(n.horizonUrl).toBe('https://horizon.example.org');
    expect(n.explorerTxTemplate).toBe('https://explorer.example/tx/{hash}');
  });

  it('fails when explicit values contradict the network', () => {
    expect(() => resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'public', NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015' })).toThrow(NetworkConfigError);
    expect(() => resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'public', NEXT_PUBLIC_HORIZON_URL: 'https://horizon-testnet.stellar.org' })).toThrow(/testnet Horizon/);
    expect(() => resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'testnet', NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE: 'https://stellar.expert/explorer/public/tx/{hash}' })).toThrow(/public explorer/);
    expect(() => resolveNetwork({ NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE: 'https://explorer.example/tx/' })).toThrow(/\{hash\}/);
    expect(() => resolveNetwork({ NEXT_PUBLIC_HORIZON_URL: 'not a url' })).toThrow(/not a valid URL/);
  });

  it('requires a passphrase and Horizon for an unknown network', () => {
    expect(() => resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'private' })).toThrow(/NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE/);
    expect(() => resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'constructor' })).toThrow(NetworkConfigError);
    const custom = resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'private', NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: 'My Private Net', NEXT_PUBLIC_HORIZON_URL: 'https://horizon.internal.example' });
    expect(custom).toMatchObject({ name: 'private', passphrase: 'My Private Net', explorerTxTemplate: 'https://horizon.internal.example/transactions/{hash}' });
  });
});

describe('network module (#273, #274)', () => {
  it('reads every value from the environment through one resolver', () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'public');
    expect(networkLabel()).toBe('public');
    expect(networkPassphrase()).toBe('Public Global Stellar Network ; September 2015');
    expect(stellarNetwork().horizonUrl).toBe('https://horizon.stellar.org');
    expect(explorerTxUrl('a b')).toBe('https://stellar.expert/explorer/public/tx/a%20b');
  });

  it('honours NEXT_PUBLIC_HORIZON_URL', () => {
    vi.stubEnv('NEXT_PUBLIC_HORIZON_URL', 'http://localhost:8000');
    expect(stellarNetwork().horizonUrl).toBe('http://localhost:8000');
  });

  it('looks accounts up through this origin, never Horizon directly', () => {
    expect(horizonAccountPath('GABC')).toBe('/horizon/accounts/GABC');
    expect(horizonAccountPath('../x')).toBe('/horizon/accounts/..%2Fx');
  });
});

describe('networkWarnings (#362)', () => {
  it('has nothing to say about the defaults of either network', () => {
    expect(networkWarnings(resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'testnet' }))).toEqual([]);
    expect(networkWarnings(resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'public' }))).toEqual([]);
  });

  it('warns when mainnet uses a testnet explorer template', () => {
    const net = resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'public', NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE: 'https://testnet.explorer.example/tx/{hash}' });
    expect(networkWarnings(net)).toEqual([expect.stringMatching(/looks like a testnet explorer, but the network is public/)]);
  });

  it('does not warn when testnet uses a testnet explorer template', () => {
    const net = resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'testnet', NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE: 'https://testnet.explorer.example/tx/{hash}' });
    expect(networkWarnings(net)).toEqual([]);
  });

  it('still refuses the stellar.expert testnet template on mainnet outright', () => {
    expect(() => resolveNetwork({ NEXT_PUBLIC_STELLAR_NETWORK: 'public', NEXT_PUBLIC_EXPLORER_TX_URL_TEMPLATE: 'https://stellar.expert/explorer/testnet/tx/{hash}' })).toThrow(/testnet explorer/);
  });
});
