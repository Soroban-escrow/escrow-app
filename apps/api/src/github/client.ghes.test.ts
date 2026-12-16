import { generateKeyPairSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { finishLogin, startLogin, type LoginDeps } from '../auth/github-login.js';
import { loadConfig } from '../config.js';
import { createGithubClient } from './client.js';

describe('GitHub Enterprise Server GITHUB_API_URL support (#333)', () => {
  let server: Server;
  let baseUrl = '';
  const hitPaths: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? '/';
      hitPaths.push(`${req.method} ${url}`);
      res.setHeader('content-type', 'application/json');

      if (req.method === 'POST' && url === '/api/v3/app/installations/99/access_tokens') {
        res.end(JSON.stringify({ token: 'ghs_ghes_token', expires_at: new Date(Date.now() + 3600_000).toISOString() }));
        return;
      }
      if (req.method === 'POST' && url === '/api/v3/repos/acme/app/issues/5/comments') {
        res.end(JSON.stringify({ id: 777 }));
        return;
      }
      if (req.method === 'POST' && url === '/login/oauth/access_token') {
        res.end(JSON.stringify({ access_token: 'gho_ghes_user_token' }));
        return;
      }
      if (req.method === 'GET' && url === '/api/v3/user') {
        res.end(JSON.stringify({ id: 4242, login: 'ghes-user', avatar_url: 'https://ghe.local/avatar.png' }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ message: 'not found' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  it('defaults GITHUB_API_URL to https://api.github.com and accepts a custom GHES URL', () => {
    const base = {
      DATABASE_URL: 'postgres://localhost:5432/test',
      BOUNTY_CONTRACT_ID: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      SESSION_SECRET: 's'.repeat(32),
      CSRF_SECRET: 'c'.repeat(32),
      GITHUB_WEBHOOK_SECRET: 'webhook-secret',
    };
    expect(loadConfig(base).GITHUB_API_URL).toBe('https://api.github.com');
    expect(loadConfig({ ...base, GITHUB_API_URL: `${baseUrl}/api/v3` }).GITHUB_API_URL).toBe(`${baseUrl}/api/v3`);
  });

  it('routes installation token exchange and REST calls to the configured GHES server', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
    const client = createGithubClient({
      appId: '12345',
      privateKey: pem,
      apiUrl: `${baseUrl}/api/v3/`,
    });

    const commentId = await client.postComment(99n, 'acme/app', 5, 'hello ghes');

    expect(commentId).toBe(777n);
    expect(hitPaths).toContain('POST /api/v3/app/installations/99/access_tokens');
    expect(hitPaths).toContain('POST /api/v3/repos/acme/app/issues/5/comments');
  });

  it('routes OAuth authorize, token exchange, and /user lookup through the GHES server', async () => {
    const db = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          user: {
            findMany: vi.fn().mockResolvedValue([]),
            update: vi.fn(),
            upsert: vi.fn().mockResolvedValue({ id: 'u1', githubId: 4242n, githubLogin: 'ghes-user' }),
          },
        })
      ),
      session: {
        create: vi.fn().mockResolvedValue({ id: 'sess-1' }),
      },
    } as unknown as LoginDeps['db'];

    const deps: LoginDeps = {
      db,
      clientId: 'cid',
      clientSecret: 'csec',
      callbackUrl: 'https://escrow.local/api/auth/callback',
      webUrl: 'https://escrow.local',
      secret: 's'.repeat(32),
      adminGithubIds: [],
      apiUrl: `${baseUrl}/api/v3`,
    };

    const started = startLogin(deps, '/me');
    const authUrl = new URL(started.url);
    expect(authUrl.origin).toBe(baseUrl);
    expect(authUrl.pathname).toBe('/login/oauth/authorize');

    const state = authUrl.searchParams.get('state') ?? undefined;
    const finished = await finishLogin(deps, { code: 'abc', state }, started.cookie);

    expect(finished.redirect).toBe('https://escrow.local/me');
    expect(hitPaths).toContain('POST /login/oauth/access_token');
    expect(hitPaths).toContain('GET /api/v3/user');
  });
});
