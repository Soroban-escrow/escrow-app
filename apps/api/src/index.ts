import { loadConfig, loadDotEnv } from './config.js';
import { createDb } from './db.js';
import { assertRpcNetworkPassphrase, createChain } from './chain/client.js';
import { webhookProducer } from './worker/queue.js';
import { healthReport } from './ops/health.js';
import { collectMetrics } from './ops/metrics.js';
import { createGithubClient } from './github/client.js';
import { githubIssueCommenter, githubNotifier } from './github/sync.js';
import { onWalletLinked } from './payouts/payout.js';
import { buildServer, type DeliveryStore } from './server.js';

loadDotEnv();
const cfg = loadConfig();
const db = createDb(cfg.DATABASE_URL);

const producer = webhookProducer(cfg.REDIS_URL);
const store: DeliveryStore = {
  insert: async (id, event) => {
    try { await db.webhookDelivery.create({ data: { id, event } }); return true; }
    catch (e) { if ((e as { code?: string }).code === 'P2002') return false; throw e; }
  },
  remove: async (id) => { await db.webhookDelivery.deleteMany({ where: { id } }); },
  enqueue: (id, event, payload) => producer.enqueue(id, event, payload),
};

const chain = createChain({ rpcUrl: cfg.STELLAR_RPC_URL, networkPassphrase: cfg.STELLAR_NETWORK_PASSPHRASE, contractId: cfg.BOUNTY_CONTRACT_ID });
await assertRpcNetworkPassphrase(chain.server, cfg.STELLAR_NETWORK_PASSPHRASE);
// a late wallet link must continue payouts that were waiting for it (BUILD_SPEC 11.3)
const gh = cfg.GITHUB_APP_ID && cfg.GITHUB_APP_PRIVATE_KEY ? createGithubClient({ appId: cfg.GITHUB_APP_ID, privateKey: cfg.GITHUB_APP_PRIVATE_KEY, apiUrl: cfg.GITHUB_API_URL }) : null;
const payoutDeps = {
  db, webUrl: cfg.WEB_PUBLIC_URL,
  chain: { getBounty: async (id: bigint) => { const b = await chain.getBounty(id); return { status: b.status.tag, relayerAllowed: b.relayer_allowed, maintainer: b.maintainer, winner: b.winner ?? null }; } },
  notifier: gh ? githubNotifier({ db, gh }) : { notify: async () => {} },
};

const app = await buildServer(cfg, store, {
  db, csrfSecret: cfg.CSRF_SECRET,
  webhooks: producer,
  adminGithubIds: (cfg.ADMIN_GITHUB_IDS ?? '').split(',').filter(Boolean).map(BigInt),
  onWalletLinked: (githubId) => onWalletLinked(payoutDeps, githubId),
  commenter: gh ? githubIssueCommenter({ db, gh }) : { comment: async () => { throw new Error('GitHub App is not configured'); } },
  ...(cfg.GITHUB_CLIENT_ID && cfg.GITHUB_CLIENT_SECRET ? { login: { db, clientId: cfg.GITHUB_CLIENT_ID, clientSecret: cfg.GITHUB_CLIENT_SECRET, callbackUrl: `${cfg.API_PUBLIC_URL}/auth/callback`, webUrl: cfg.WEB_PUBLIC_URL, secret: cfg.SESSION_SECRET, adminGithubIds: (cfg.ADMIN_GITHUB_IDS ?? '').split(',').filter(Boolean).map(BigInt) } } : {}),
  chain: { ...chain, getBounty: async (id) => ({ status: (await chain.getBounty(id)).status.tag }) },
  tokens: [
    ...(cfg.TOKEN_USDC_CONTRACT_ID ? [{ address: cfg.TOKEN_USDC_CONTRACT_ID, symbol: 'USDC', decimals: 7 }] : []),
    ...(cfg.TOKEN_XLM_CONTRACT_ID ? [{ address: cfg.TOKEN_XLM_CONTRACT_ID, symbol: 'XLM', decimals: 7 }] : []),
  ],
}, () => healthReport({ db, latestLedger: async () => (await chain.server.getLatestLedger()).sequence, queueDepth: producer.depth }),
  () => collectMetrics(db, async () => (await chain.server.getLatestLedger()).sequence, cfg.REDIS_URL));
// on Vercel the function wrapper in api/index.js hands requests to the app instead of listening
if (!process.env.VERCEL) await app.listen({ port: cfg.PORT, host: '0.0.0.0' });
export default app;
