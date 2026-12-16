import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { validateEscrowConfig } from './config-validator.js';

const BASE_ENV = {
  DATABASE_URL: 'postgres://localhost:5432/test',
  BOUNTY_CONTRACT_ID: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  SESSION_SECRET: 's'.repeat(32),
  CSRF_SECRET: 'c'.repeat(32),
  GITHUB_WEBHOOK_SECRET: 'webhook-secret',
};

describe('config URL scheme and explorer template validation (#343)', () => {
  it('allows http localhost URLs outside production', () => {
    const cfg = loadConfig({
      ...BASE_ENV,
      NODE_ENV: 'development',
      API_PUBLIC_URL: 'http://localhost:3001',
      WEB_PUBLIC_URL: 'http://localhost:3000',
    });
    expect(cfg.API_PUBLIC_URL).toBe('http://localhost:3001');
    expect(cfg.WEB_PUBLIC_URL).toBe('http://localhost:3000');
  });

  it('rejects http API_PUBLIC_URL in production', () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        NODE_ENV: 'production',
        API_PUBLIC_URL: 'http://api.example.com',
        WEB_PUBLIC_URL: 'https://app.example.com',
      })
    ).toThrow(/API_PUBLIC_URL must use https:\/\/ in production/);
  });

  it('rejects http WEB_PUBLIC_URL in production', () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        NODE_ENV: 'production',
        API_PUBLIC_URL: 'https://api.example.com',
        WEB_PUBLIC_URL: 'http://app.example.com',
      })
    ).toThrow(/WEB_PUBLIC_URL must use https:\/\/ in production/);
  });

  it('rejects default localhost URLs in production', () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        NODE_ENV: 'production',
      })
    ).toThrow(/API_PUBLIC_URL must use https:\/\/ in production/);
  });

  it('accepts https API_PUBLIC_URL and WEB_PUBLIC_URL in production', () => {
    const cfg = loadConfig({
      ...BASE_ENV,
      NODE_ENV: 'production',
      API_PUBLIC_URL: 'https://api.example.com',
      WEB_PUBLIC_URL: 'https://app.example.com',
    });
    expect(cfg.API_PUBLIC_URL).toBe('https://api.example.com');
    expect(cfg.WEB_PUBLIC_URL).toBe('https://app.example.com');
  });

  it('rejects EXPLORER_TX_URL_TEMPLATE without {hash}', () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        EXPLORER_TX_URL_TEMPLATE: 'https://stellar.expert/explorer/testnet/tx/',
      })
    ).toThrow(/EXPLORER_TX_URL_TEMPLATE must contain the \{hash\} placeholder/);
  });

  it('accepts EXPLORER_TX_URL_TEMPLATE containing {hash}', () => {
    const cfg = loadConfig({
      ...BASE_ENV,
      EXPLORER_TX_URL_TEMPLATE: 'https://stellar.expert/explorer/public/tx/{hash}',
    });
    expect(cfg.EXPLORER_TX_URL_TEMPLATE).toBe('https://stellar.expert/explorer/public/tx/{hash}');
  });

  it('validateEscrowConfig enforces https public URLs in production', () => {
    const res = validateEscrowConfig({
      nodeEnv: 'production',
      apiPublicUrl: 'http://api.example.com',
      webPublicUrl: 'http://web.example.com',
      explorerTxUrlTemplate: 'https://stellar.expert/explorer/public/tx/',
    });
    expect(res.valid).toBe(false);
    expect(res.errors).toContain('API_PUBLIC_URL must use https:// in production');
    expect(res.errors).toContain('WEB_PUBLIC_URL must use https:// in production');
    expect(res.errors).toContain('EXPLORER_TX_URL_TEMPLATE must contain the {hash} placeholder');
  });
});
