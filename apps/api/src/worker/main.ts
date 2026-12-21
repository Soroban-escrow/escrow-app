import pino from 'pino';
import { Redis } from 'ioredis';
import { loadCommandLimits, loadConfig, loadDotEnv } from '../config.js';
import { createChain, trustlineCheck } from '../chain/client.js';
import { createDb } from '../db.js';
import { run as runIndexer, type AppliedBounty } from '../indexer/indexer.js';
import { notifyWebRevalidate, revalidateTargetFromEnv, revalidationTagsFor } from '../indexer/revalidate.js';
import { alertSender, collectAlerts, ALERT_COOLDOWN_MS, indexerLagMonitor, redisCooldown } from '../ops/alerts.js';
import { recordJobMetric, recordRelayerBalance } from '../ops/metrics.js';
import { sendRefundReminders } from '../ops/reminders.js';
import { sendSignatureReminders } from '../ops/signatureReminders.js';
import { runRelayer } from '../payouts/loop.js';
import { createRelayer } from '../payouts/relayer.js';
import { anthropicModel } from '../ai/anthropic.js';
import { runPrReview } from '../ai/pipeline.js';
import { createGithubClient, asPort } from '../github/client.js';
import type { GithubPort } from '../github/commands.js';
import { announcePayout, githubIssueCommenter, githubNotifier, handleApplied, refreshBountyCard, retryPendingRejectComments } from '../github/sync.js';
import { syncFundingIntentComments } from '../github/intent-comments.js';
import { dispatchWebhook } from './dispatch.js';
import { reviewProducer, reviewWorker } from './review-queue.js';
import { webhookQueueMonitor, webhookWorker } from './queue.js';

loadDotEnv();
const cfg = loadConfig();
const db = createDb(cfg.DATABASE_URL);
const chain = createChain({ rpcUrl: cfg.STELLAR_RPC_URL, networkPassphrase: cfg.STELLAR_NETWORK_PASSPHRASE, contractId: cfg.BOUNTY_CONTRACT_ID });
const logger = pino({ level: cfg.LOG_LEVEL, redact: ['req.headers.authorization', 'req.headers.cookie'] });
const log = (msg: string, extra?: unknown) => logger.info({ extra }, msg);
const deliveryLog = (deliveryId?: string) => {
  const child = logger.child({ deliveryId: deliveryId ?? 'unknown' });
  return (msg: string, extra?: unknown) => child.info({ extra }, msg);
};

// Without GitHub App credentials the worker still runs, but jobs that need GitHub fail loudly and the
// queue retries them, rather than silently doing nothing.
const notConfigured = () => { throw new Error('GitHub App is not configured (see docs/GITHUB_APP.md)'); };
const ghClient = cfg.GITHUB_APP_ID && cfg.GITHUB_APP_PRIVATE_KEY
  ? createGithubClient({ appId: cfg.GITHUB_APP_ID, privateKey: cfg.GITHUB_APP_PRIVATE_KEY, apiUrl: cfg.GITHUB_API_URL })
  : null;
const gh: GithubPort = ghClient ? asPort(ghClient) : { getPermission: async () => notConfigured(), postComment: async () => notConfigured() };

const usdc = cfg.TOKEN_USDC_CONTRACT_ID;
const xlm = cfg.TOKEN_XLM_CONTRACT_ID;
// #316: amount limits and duration bounds come from the deployed contract, read once at startup.
// A worker that cannot read them stops here rather than quoting limits the contract would reject.
const commandLimits = await loadCommandLimits(chain, { USDC: usdc, XLM: xlm });
log('command limits loaded from contract', {
  minDays: commandLimits.minDays, maxDays: commandLimits.maxDays,
  tokens: Object.fromEntries(Object.entries(commandLimits.tokens).map(([k, t]) => [k, { min: String(t.min), max: String(t.max) }])),
});
const symbolFor = (t: string) => (t === usdc ? 'USDC' : t === xlm ? 'XLM' : `${t.slice(0, 4)}…`);
// Shared GitHub sync deps: used both by chain events and by webhook-driven card refreshes.
const sync = ghClient ? { db, gh: ghClient, webUrl: cfg.WEB_PUBLIC_URL, symbolFor, log } : null;
// AI review: needs the GitHub App (to read PRs and comment) and an Anthropic key. Off otherwise.
const reviewsOn = Boolean(ghClient && cfg.ANTHROPIC_API_KEY);
const reviews = reviewsOn ? reviewProducer(cfg.REDIS_URL) : null;
if (!reviewsOn) log('AI review disabled: needs the GitHub App and ANTHROPIC_API_KEY');

const notifier = ghClient ? githubNotifier({ db, gh: ghClient }) : { notify: async (b: bigint, pr: number, m: string) => log('notify skipped (GitHub App not configured)', { b: String(b), pr, m }) };

const deps = {
  db,
  commands: { db, gh, webUrl: cfg.WEB_PUBLIC_URL, ...(reviews ? { requestReview: (id: bigint) => reviews.schedule(id, 0, true) } : {}), ...commandLimits },
  pulls: {
    db, webUrl: cfg.WEB_PUBLIC_URL, ...(reviews ? { reviewTrigger: (id: bigint) => void reviews.schedule(id).catch((e) => log('review schedule failed', e instanceof Error ? e.message : String(e))) } : {}),
    chain: { getBounty: async (id: bigint) => { const b = await chain.getBounty(id); return { status: b.status.tag, relayerAllowed: b.relayer_allowed, maintainer: b.maintainer, winner: b.winner ?? null, token: b.token }; } },
    notifier,
    // #313: give up on a payout after this many failed attempts; the alert pass reports it
    maxAttempts: cfg.PAYOUT_MAX_ATTEMPTS,
    // #315: a winner without a USDC trustline goes back to PENDING_WALLET instead of burning relayer fees
    walletCanReceive: trustlineCheck({ horizonUrl: cfg.STELLAR_HORIZON_URL, usdcToken: usdc, ...(cfg.USDC_ISSUER ? { usdcIssuer: cfg.USDC_ISSUER } : {}) }),
  },
  notifier,
  refreshCard: async (bountyId: bigint) => {
    if (!sync) return log('card refresh skipped (GitHub App not configured)', { bounty: String(bountyId) });
    await refreshBountyCard(sync, bountyId);
  },
  log,
};

// Shared durable counters: the API serves metrics; the worker updates outcomes.
const metricsRedis = new Redis(cfg.REDIS_URL, { maxRetriesPerRequest: null });
const countJob = async (kind: 'webhook' | 'review', result: string) => {
  try { await recordJobMetric(metricsRedis, kind, result); }
  catch (error) { logger.warn({ err: error }, 'could not record job metric'); }
};
const ac = new AbortController();
const reviewConsumer = reviewsOn
  ? reviewWorker(cfg.REDIS_URL, async (prId, force) => {
      try {
        const outcome = await runPrReview({
          db, gh: ghClient!, model: anthropicModel(cfg.ANTHROPIC_API_KEY!, cfg.AI_MODEL), modelName: cfg.AI_MODEL,
          maxPerPrPerDay: cfg.AI_MAX_REVIEWS_PER_PR_PER_DAY, maxPerRepoPerDay: cfg.AI_MAX_REVIEWS_PER_REPO_PER_DAY, maxTokensPerDay: cfg.AI_MAX_TOKENS_PER_DAY, log,
        }, prId, { force });
        await countJob('review', outcome);
        log('review', { pr: String(prId), outcome });
      } catch (error) {
        await countJob('review', 'error');
        throw error;
      }
    })
  : null;
const relayer = cfg.RELAYER_SECRET
  ? createRelayer({ rpcUrl: cfg.STELLAR_RPC_URL, networkPassphrase: cfg.STELLAR_NETWORK_PASSPHRASE, contractId: cfg.BOUNTY_CONTRACT_ID, secret: cfg.RELAYER_SECRET })
  : null;
const relayerDone: Promise<unknown> = relayer ? runRelayer(deps.pulls, relayer, ac.signal, 5000, log) : Promise.resolve();
if (!relayer) log('relayer disabled: RELAYER_SECRET not set (testnet/dev only; mainnet needs a KMS signer)');

// Reminders are real issue comments when GitHub is configured; otherwise they fail without being marked as sent.
const commenter = ghClient ? githubIssueCommenter({ db, gh: ghClient }) : { comment: async () => notConfigured() };
const reminderTimer = setInterval(() => {
  sendRefundReminders({ db, graceMs: 72 * 3600e3, webUrl: cfg.WEB_PUBLIC_URL, log, commenter: ghClient ? githubIssueCommenter({ db, gh: ghClient }) : { comment: async () => notConfigured() } })
    .catch((e) => log('reminders skipped', e instanceof Error ? e.message : String(e)));
  sendSignatureReminders({ db, commenter, webUrl: cfg.WEB_PUBLIC_URL, log })
    .catch((e) => log('signature reminders skipped', e instanceof Error ? e.message : String(e)));
  // rejection follow-ups that failed to post are retried here, without touching the rejected row
  retryPendingRejectComments({ db, commenter, log })
    .catch((e) => log('reject comment retry skipped', e instanceof Error ? e.message : String(e)));
}, 3600e3);

// #91: funding-link comments are rewritten once their link is used, expires or is replaced (#92).
// Runs every minute and right after a funded event, so a dead link does not stay clickable for long.
const syncIntentComments = () => {
  if (!ghClient) return;
  syncFundingIntentComments({ db, gh: ghClient, webUrl: cfg.WEB_PUBLIC_URL, symbolFor, log })
    .catch((e) => log('funding comment sync skipped', e instanceof Error ? e.message : String(e)));
};
const intentCommentTimer = setInterval(syncIntentComments, 60_000);

// Cooldowns live in Redis (with a TTL), so a deploy or crash does not re-send every active alert.
const cooldownRedis = new Redis(cfg.REDIS_URL, { maxRetriesPerRequest: null });
const webhookQueue = webhookQueueMonitor(cfg.REDIS_URL);
const send = alertSender(cfg.ALERT_WEBHOOK_URL, log, ALERT_COOLDOWN_MS, fetch, redisCooldown(cooldownRedis), cfg.ALERT_WEBHOOK_FORMAT);
const alertTimer = setInterval(async () => {
  try {
    const [balance, latest] = await Promise.all([relayer?.balanceXlm().catch(() => undefined), chain.server.getLatestLedger().then((l) => l.sequence).catch(() => undefined)]);
    await send(await collectAlerts({ db, minRelayerXlm: cfg.RELAYER_MIN_XLM_ALERT, recordRelayerBalance: (xlm) => recordRelayerBalance(metricsRedis, xlm), submittedStaleMinutes: cfg.ALERT_SUBMITTED_STALE_MINUTES, indexerLagAlertLedgers: cfg.INDEXER_LAG_ALERT_LEDGERS, lagMonitor, webhookQueue: webhookQueue.counts, webhookFailedAlert: cfg.WEBHOOK_FAILED_ALERT, webhookWaitingAlert: cfg.WEBHOOK_WAITING_ALERT, ...(balance !== undefined ? { relayerBalanceXlm: balance } : {}), ...(latest !== undefined ? { latestLedger: latest } : {}) }));
  } catch (e) { log('alert check failed', e instanceof Error ? e.message : String(e)); }
}, 60_000);
const webhookDeps = (jobLog: (msg: string, extra?: unknown) => void) => ({
  ...deps,
  log: jobLog,
  pulls: {
    ...deps.pulls,
    ...(reviews ? { reviewTrigger: (prId: bigint) => void reviews.schedule(prId).catch((e) => jobLog('review schedule failed', e instanceof Error ? e.message : String(e))) } : {}),
  },
  refreshCard: async (bountyId: bigint) => {
    if (!sync) return jobLog('card refresh skipped (GitHub App not configured)', { bounty: String(bountyId) });
    await refreshBountyCard({ ...sync, log: jobLog }, bountyId);
  },
});
const w = webhookWorker(cfg.REDIS_URL, async (job) => {
  const jobLog = deliveryLog(job.deliveryId);
  try {
    const result = await dispatchWebhook(webhookDeps(jobLog) as never, job.event, job.payload);
    await countJob('webhook', result.startsWith('ignored') ? 'ignored' : 'success');
    jobLog('webhook handled', { id: job.id, deliveryId: job.deliveryId, event: job.event, result });
  } catch (error) {
    await countJob('webhook', 'error');
    throw error;
  }
});
w.worker.on('failed', (j, e) => deliveryLog(j?.data.deliveryId ?? j?.data.id)('webhook job failed', { id: j?.id, error: e.message }));
// every chain event for a bounty refreshes its GitHub card (coalesced per batch; releases announce payout)
const githubOnApplied = sync ? handleApplied(sync, cfg.EXPLORER_TX_URL_TEMPLATE, log) : undefined;
// After commit, purge the web app's cached pages for the bounty (no-op unless REVALIDATE_URL and REVALIDATE_SECRET are set).
const revalidateTarget = revalidateTargetFromEnv(process.env);
const onApplied: ((a: AppliedBounty) => void) | undefined = githubOnApplied || revalidateTarget || ghClient
  ? (a) => {
      githubOnApplied?.(a);
      if (a.kinds.includes('funded')) syncIntentComments();
      if (revalidateTarget) void notifyWebRevalidate(revalidateTarget, revalidationTagsFor(a.bountyId), { log });
    }
  : undefined;
// The loop promises are kept so shutdown can await an in-flight pass instead of exiting mid-write (#86).
const indexerDone = runIndexer({ db, server: chain.server, contractId: cfg.BOUNTY_CONTRACT_ID, log, onAlert: (m) => void send([m]), ...(onApplied ? { onApplied } : {}) }, ac.signal);
const loopsDone = Promise.allSettled([indexerDone, relayerDone]);
const SHUTDOWN_LOOP_TIMEOUT_MS = 10_000;
let shuttingDown = false;
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => {
  if (shuttingDown) return;
  shuttingDown = true;
  ac.abort();
  clearInterval(alertTimer);
  clearInterval(reminderTimer);
  clearInterval(intentCommentTimer);
  const loopTimeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), SHUTDOWN_LOOP_TIMEOUT_MS).unref());
  void Promise.race([loopsDone, loopTimeout]).then((outcome) => {
    if (outcome === 'timeout') log('shutdown: loops did not stop in time, exiting anyway', { timeoutMs: SHUTDOWN_LOOP_TIMEOUT_MS });
    return Promise.all([w.close(), webhookQueue.close(), reviewConsumer?.close(), reviews?.close()]);
  }).then(() => { metricsRedis.disconnect(); cooldownRedis.disconnect(); process.exit(0); });
});
log('worker started');
