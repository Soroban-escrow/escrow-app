import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { net } from '@skillescrow/shared';
import { createChallenge, unlinkWallet, verifyChallenge, WalletError } from '../auth/wallet.js';
import type { IssueCommenter } from '../ops/reminders.js';
import { COOKIE, csrfToken, csrfValid, destroySession, destroyAllSessions, destroyUserSession, getSessionUser, listUserSessions, renewSessionIfNeeded, storedSessionId } from '../auth/session.js';
import { parseCookies } from '../auth/cookies.js';
import { clearSessionCookie, clearStateCookie, finishLogin, LoginError, OAUTH_COOKIE, sessionCookie, startLogin, stateCookie, type LoginDeps } from '../auth/github-login.js';
import type { Db } from '../db.js';
import { mutationLimit as limit } from './limits.js';
import { registerAdmin, type AdminChain } from './admin.js';
import type { WebhookDeadLetters } from '../worker/queue.js';
import { registerFunding, type FundingChain } from './funding.js';
import { rankBountyPrs } from '../ai/ranking.js';
import { err, ser, type Authed } from './http.js';
import { scheduleWalletFollowUp, type RetryOptions } from './wallet-followup.js';

export interface ApiDeps {
  db: Db;
  csrfSecret: string;
  /** GitHub user ids with admin rights, derived from current config (not the login-time snapshot). */
  adminGithubIds?: bigint[];
  /** called after a wallet is linked (continues pending payouts) */
  onWalletLinked?: (githubId: bigint) => Promise<unknown>;
  /** retry policy for the background payout follow-up after a wallet link */
  walletFollowUpRetry?: RetryOptions;
  /** enables the funding, release and refund routes */
  chain?: FundingChain & AdminChain & {
    getConfig?: () => Promise<{ fee_bps: number; grace_secs: bigint; min_duration_secs: bigint; max_duration_secs: bigint }>;
    getTokenLimits?: (token: string) => Promise<{ min_amount: bigint; max_amount: bigint } | null>;
  };
  tokens?: Array<{ address: string; symbol: string; decimals: number }>;
  /** enables GitHub sign-in (/auth/login, /auth/callback) */
  login?: LoginDeps;
  /** posts admin dispute decisions back to the issue; failures are retried by the worker */
  commenter?: IssueCommenter;
  /** failed webhook jobs for /admin/webhooks/failed (#317) */
  webhooks?: WebhookDeadLetters;
}

export const walletBodySchema = z.object({ address: z.string() });
export const logoutAllBodySchema = z.object({ keepCurrent: z.boolean().default(false) });
export const verifyBodySchema = z.object({ challengeId: z.string(), signature: z.string() });
export const listQuerySchema = z.object({
  status: z.enum(['OPEN', 'RELEASED', 'REFUNDED', 'DISPUTED', 'RESOLVED', 'ALL']).optional(),
  token: z.string().optional(),
  repo: z.string().max(200).optional(),
  minAmount: z.string().regex(/^\d+$/).optional(),
  q: z.string().max(100).optional(),
  sort: z.enum(['newest', 'highest', 'ending']).default('newest'),
  cursor: z.string().regex(/^\d{1,18}$/).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const paginationQuerySchema = z.object({
  cursor: z.string().regex(/^\d{1,18}$/).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export function registerApi(app: FastifyInstance, d: ApiDeps) {
  const cookies = (req: FastifyRequest) => parseCookies(req.headers.cookie);
  const secure = d.login?.callbackUrl.startsWith('https://') ?? false;

  const configCache = { data: null as unknown, timestamp: 0, stale: false };
  const CONFIG_CACHE_TTL = 30_000;

  async function requireUser(req: Authed, reply: FastifyReply, mutating: boolean) {
    const sid = cookies(req)[COOKIE];
    const user = await getSessionUser(d.db, sid);
    if (!user || !sid) return err(reply, 401, 'unauthenticated', 'sign in first');
    if (mutating && !csrfValid(d.csrfSecret, sid, req.headers['x-csrf-token'])) return err(reply, 403, 'csrf', 'missing or invalid CSRF token');
    req.user = user;
    req.sessionId = sid;
    // sliding renewal: extend the session when less than half its lifetime remains
    const newMaxAge = await renewSessionIfNeeded(d.db, sid);
    if (newMaxAge) reply.header('set-cookie', sessionCookie(sid, newMaxAge, secure));
    return undefined;
  }
  const authed = (mutating: boolean) => ({
    preHandler: async (req: FastifyRequest, reply: FastifyReply) => requireUser(req as Authed, reply, mutating),
  });
  const mutationLimit = limit(20);

  if (d.login) {
    const login = d.login;
    app.get('/auth/login', async (req, reply) => {
      const { url, cookie } = startLogin(login, (req.query as { next?: string }).next);
      return reply.header('set-cookie', stateCookie(cookie, secure)).redirect(url);
    });
    app.get('/auth/callback', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
      try {
        const r = await finishLogin(login, req.query as { code?: string; state?: string }, cookies(req)[OAUTH_COOKIE]);
        return reply.header('set-cookie', [sessionCookie(r.sessionId, r.maxAgeSeconds, secure), clearStateCookie]).redirect(r.redirect);
      } catch (e) {
        if (e instanceof LoginError) return reply.header('set-cookie', clearStateCookie).code(e.status).send({ error: { code: e.code, message: e.message } });
        throw e;
      }
    });
  }

  app.get('/auth/me', authed(false), async (req) => {
    const u = (req as Authed).user!;
    const isAdmin = d.adminGithubIds ? d.adminGithubIds.includes(u.githubId) : u.isAdmin;
    return { id: u.id, login: u.githubLogin, avatarUrl: u.avatarUrl, wallet: u.wallet, isAdmin, csrfToken: csrfToken(d.csrfSecret, (req as Authed).sessionId!) };
  });

  app.post('/auth/logout', authed(true), async (req, reply) => {
    await destroySession(d.db, (req as Authed).sessionId!);
    return reply.header('set-cookie', clearSessionCookie(secure)).send({ ok: true });
  });

  // #321: { "keepCurrent": true } signs out every other browser and keeps this one signed in.
  app.post('/auth/logout-all', authed(true), async (req, reply) => {
    const body = logoutAllBodySchema.safeParse(req.body ?? {});
    if (!body.success) return err(reply, 400, 'bad_request', 'keepCurrent must be a boolean');
    const r = req as Authed;
    if (body.data.keepCurrent) {
      const removed = await destroyAllSessions(d.db, r.user!.id, r.sessionId!);
      return { ok: true, signedOut: removed.count };
    }
    await destroyAllSessions(d.db, r.user!.id);
    return reply.header('set-cookie', clearSessionCookie(secure)).send({ ok: true });
  });
  // #320: a user can audit their own logins (coarse IP prefix plus user agent)
  // and revoke a single suspicious session without signing out everywhere.
  app.get('/auth/sessions', authed(false), async (req) => {
    const u = (req as Authed).user!;
    // rows carry the stored (hashed) id, so compare against the hash of this request's cookie
    const current = storedSessionId((req as Authed).sessionId!);
    const rows = await listUserSessions(d.db, u.id);
    return ser(rows.map((r) => ({ ...r, current: r.id === current })));
  });
  app.delete('/auth/sessions/:id', { ...authed(true), ...mutationLimit }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^[0-9a-f]{64}$/.test(id)) return err(reply, 400, 'bad_request', 'invalid session id');
    const removed = await destroyUserSession(d.db, id, (req as Authed).user!.id);
    if (!removed.count) return err(reply, 404, 'not_found', 'no such session for this user');
    return { ok: true };
  });
  // #326: per-day and per-repository AI review usage for operators.
  app.get('/admin/ai/usage', authed(false), async (req, reply) => {
    const u = (req as Authed).user!;
    const isAdmin = d.adminGithubIds ? d.adminGithubIds.includes(u.githubId) : u.isAdmin;
    if (!isAdmin) return err(reply, 403, 'forbidden', 'admins only');
    const since = new Date(Date.now() - 30 * 86_400_000);
    const rows = await d.db.aiReview.findMany({
      where: { createdAt: { gte: since } },
      include: { pr: { include: { bounties: { include: { bounty: { select: { repo: { select: { fullName: true } } } } } } } } },
      orderBy: { createdAt: 'desc' },
    });
    const totals = { reviews: rows.length, inputTokens: 0, outputTokens: 0 };
    const perKey = new Map<string, { day: string; repo: string; reviews: number; inputTokens: number; outputTokens: number; models: string[] }>();
    for (const r of rows) {
      totals.inputTokens += r.inputTokens;
      totals.outputTokens += r.outputTokens;
      const day = r.createdAt.toISOString().slice(0, 10);
      const repo = r.pr.bounties[0]?.bounty.repo.fullName ?? 'unlinked';
      const key = `${day}|${repo}`;
      const acc = perKey.get(key) ?? { day, repo, reviews: 0, inputTokens: 0, outputTokens: 0, models: [] };
      acc.reviews += 1; acc.inputTokens += r.inputTokens; acc.outputTokens += r.outputTokens;
      if (!acc.models.includes(r.model)) acc.models.push(r.model);
      perKey.set(key, acc);
    }
    return ser({ totals, perDayPerRepo: [...perKey.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.repo.localeCompare(b.repo))) });
  });

  app.post('/wallet/challenge', { ...authed(true), ...mutationLimit }, async (req, reply) => {
    const body = walletBodySchema.safeParse(req.body);
    if (!body.success) return err(reply, 400, 'bad_request', 'address required');
    try {
      return await createChallenge({ db: d.db }, (req as Authed).user!.id, body.data.address);
    } catch (e) {
      if (e instanceof WalletError) return err(reply, e.status, e.code, e.message);
      throw e;
    }
  });
  app.post('/wallet/verify', { ...authed(true), ...mutationLimit }, async (req, reply) => {
    const body = verifyBodySchema.safeParse(req.body);
    if (!body.success) return err(reply, 400, 'bad_request', 'challengeId and signature required');
    const u = (req as Authed).user!;
    let result: Awaited<ReturnType<typeof verifyChallenge>>;
    try {
      result = await verifyChallenge({ db: d.db }, u.id, body.data.challengeId, body.data.signature);
    } catch (e) {
      if (e instanceof WalletError) return err(reply, e.status, e.code, e.message);
      throw e;
    }
    if (d.onWalletLinked) {
      const onWalletLinked = d.onWalletLinked;
      scheduleWalletFollowUp(() => onWalletLinked(u.githubId), {
        ...d.walletFollowUpRetry,
        log: (message, extra) => app.log.error({ extra }, message),
      });
    }
    return result;
  });
  app.delete('/wallet', authed(true), async (req) => {
    await unlinkWallet({ db: d.db }, (req as Authed).user!.id);
    return { ok: true };
  });

  if (d.chain) {
    registerFunding(app, { db: d.db, chain: d.chain }, authed);
    registerAdmin(app, { db: d.db, chain: d.chain, commenter: d.commenter, adminGithubIds: d.adminGithubIds ?? [], webhooks: d.webhooks }, authed);
  }

  // ---- public reads ----
  // Bounties on private repositories are excluded from every public read (list,
  // detail, profile and filters). We chose exclusion over redaction so that no
  // title, repo name or criteria can leak; the maintainer still sees them on /me.
  app.get('/config', async (_req, reply) => {
    const now = Date.now();
    const isCacheFresh = configCache.data && now - configCache.timestamp < CONFIG_CACHE_TTL;

    if (isCacheFresh) return ser(configCache.data);

    try {
      const config = await d.chain?.getConfig?.();
      const tokens = await Promise.all((d.tokens ?? []).map(async (token) => {
        const limits = await d.chain?.getTokenLimits?.(token.address);
        return { ...token, minAmount: limits?.min_amount.toString() ?? null, maxAmount: limits?.max_amount.toString() ?? null };
      }));
      const result = { feeBps: config?.fee_bps ?? null, graceSecs: config?.grace_secs ?? null, minDurationSecs: config?.min_duration_secs ?? null, maxDurationSecs: config?.max_duration_secs ?? null, tokens };
      configCache.data = result;
      configCache.timestamp = now;
      configCache.stale = false;
      return ser(result);
    } catch {
      if (configCache.data) {
        configCache.stale = true;
        return reply.header('cache-control', 'no-cache').code(200).send(ser(configCache.data));
      }
      return err(reply, 503, 'config_unavailable', 'escrow configuration is temporarily unavailable');
    }
  });

  app.get('/filters', async () => {
    const [repos, tokens] = await Promise.all([
      d.db.repo.findMany({ where: { private: false, bounties: { some: {} } }, select: { fullName: true }, orderBy: { fullName: 'asc' } }),
      d.db.bounty.findMany({ where: { repo: { is: { private: false } } }, distinct: ['token'], select: { token: true }, orderBy: { token: 'asc' } }),
    ]);
    return { statuses: ['OPEN', 'RELEASED', 'REFUNDED', 'DISPUTED', 'RESOLVED'], tokens: tokens.map((x) => x.token), repositories: repos.map((x) => x.fullName) };
  });

  app.get('/bounties', async (req, reply) => {
    const p = listQuerySchema.safeParse(req.query);
    if (!p.success) {
      const issues = p.error.issues.map((i) => i.path.join('.') || 'query').filter(Boolean);
      return err(reply, 400, 'bad_request', `invalid query${issues.length > 0 ? `: ${issues.join(', ')}` : ''}`);
    }
    const f = p.data;
    const rows = await d.db.bounty.findMany({
      where: {
        repo: { is: { private: false } },
        ...(f.status && f.status !== 'ALL' ? { status: f.status } : f.status === 'ALL' ? {} : { status: 'OPEN' }),
        ...(f.token ? { token: f.token } : {}),
        ...(f.repo ? { repo: { fullName: f.repo } } : {}),
        ...(f.minAmount ? { amount: { gte: f.minAmount } } : {}),
        ...(f.q ? { OR: [{ issueTitle: { contains: f.q, mode: 'insensitive' as const } }, { repo: { fullName: { contains: f.q, mode: 'insensitive' as const } } }] } : {}),
      },
      orderBy: f.sort === 'highest' ? [{ amount: 'desc' }, { id: 'desc' }] : f.sort === 'ending' ? [{ deadline: 'asc' }, { id: 'desc' }] : [{ id: 'desc' }],
      include: { repo: { select: { fullName: true } }, _count: { select: { prs: true } } },
      take: f.limit + 1,
      ...(f.cursor ? { skip: 1, cursor: { id: BigInt(f.cursor) } } : {}),
    });
    const items = rows.slice(0, f.limit).map((b) => ({
      id: b.id,
      repo: b.repo,
      issueNumber: b.issueNumber,
      issueTitle: b.issueTitle,
      issueUrl: b.issueUrl,
      token: b.token,
      amount: b.amount,
      feeBps: b.feeBps,
      deadline: b.deadline,
      status: b.status,
      prs: b._count.prs,
      createdAt: b.createdAt,
    }));
    return ser({ items, nextCursor: rows.length > f.limit ? items.at(-1)?.id : null });
  });

  app.get('/bounties/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^\d{1,18}$/.test(id)) return err(reply, 404, 'not_found', 'bounty not found');
    const b = await d.db.bounty.findFirst({
      where: { id: BigInt(id), repo: { is: { private: false } } },
      include: { repo: { select: { fullName: true } }, prs: { include: { pr: { include: { reviews: { orderBy: { createdAt: 'desc' }, take: 1 } } } } }, payouts: { select: { status: true, prNumber: true, txHash: true, createdAt: true, updatedAt: true } } },
    });
    if (!b) return err(reply, 404, 'not_found', 'bounty not found');
    // #97: the same rankPrs ranking the PR comment shows; null for closed, merged or unreviewed PRs
    const ranks = await rankBountyPrs(d.db, b.id);
    // #327: expose when each review was made and for which commit, plus the
    // PR's current head, so clients can mark a verdict stale after a force push.
    return ser({
      id: b.id,
      repo: b.repo,
      issueNumber: b.issueNumber,
      issueTitle: b.issueTitle,
      issueUrl: b.issueUrl,
      criteria: b.criteria,
      token: b.token,
      amount: b.amount,
      feeBps: b.feeBps,
      deadline: b.deadline,
      relayerAllowed: b.relayerAllowed,
      status: b.status,
      winnerAddress: b.winnerAddress,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      prs: b.prs.map((l) => ({
        id: l.pr.id,
        number: l.pr.number,
        authorGithubId: l.pr.authorGithubId,
        state: l.pr.state,
        title: l.pr.title,
        url: l.pr.url,
        headSha: l.pr.headSha,
        rank: ranks.get(String(l.pr.id)) ?? null,
        reviews: l.pr.reviews.map((r) => ({
          verdict: r.verdict, score: r.score, flags: r.flags, criteria: (r.result as { criteria?: unknown }).criteria ?? undefined,
          summary: (r.result as { summary?: unknown }).summary ?? undefined,
          createdAt: r.createdAt, model: r.model, headSha: r.headSha, inputTokens: r.inputTokens, outputTokens: r.outputTokens,
        })),
      })),
      payouts: b.payouts,
    });
  });

  app.post('/bounties/:id/dispute', { ...authed(true), ...mutationLimit }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^\d{1,18}$/.test(id)) return err(reply, 404, 'not_found', 'bounty not found');
    const body = z.object({ reason: z.string().trim().min(3).max(2000) }).safeParse(req.body);
    if (!body.success) return err(reply, 400, 'bad_request', 'a reason is required');
    const u = (req as Authed).user!;
    const bounty = await d.db.bounty.findUnique({ where: { id: BigInt(id) }, include: { prs: { include: { pr: true } } } });
    if (!bounty) return err(reply, 404, 'not_found', 'bounty not found');
    const contributor = bounty.prs.some((link) => link.pr.authorGithubId === u.githubId);
    if (bounty.maintainerGithubId !== u.githubId && !contributor) return err(reply, 403, 'forbidden', 'only the maintainer or a linked contributor can request a dispute');
    if (!['OPEN', 'DISPUTED'].includes(bounty.status)) return err(reply, 409, 'wrong_state', 'this bounty is no longer disputable');
    const existing = await d.db.dispute.findFirst({ where: { bountyId: bounty.id, status: { in: ['requested', 'opened_onchain'] } } });
    if (existing) return err(reply, 409, 'already_requested', 'a dispute is already being reviewed');
    const dispute = await d.db.dispute.create({ data: { bountyId: bounty.id, openedByGithubId: u.githubId, reason: body.data.reason, evidence: {}, status: 'requested' } });
    await d.db.auditLog.create({ data: { actor: `github:${u.githubId}`, action: 'dispute.requested', target: `bounty:${bounty.id}`, data: { source: 'web' } } });
    return { id: dispute.id, status: dispute.status };
  });
  app.get('/bounties/:id/dispute', authed(false), async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^\d{1,18}$/.test(id)) return err(reply, 404, 'not_found', 'bounty not found');
    const u = (req as Authed).user!;
    const existing = await d.db.dispute.findFirst({
      where: { bountyId: BigInt(id), openedByGithubId: u.githubId, status: { in: ['requested', 'opened_onchain'] } },
      select: { id: true, status: true, createdAt: true },
    });
    return { dispute: existing ? { id: existing.id, status: existing.status, createdAt: existing.createdAt } : null };
  });

  app.get('/me/earnings', authed(false), async (req) => {
    const p = paginationQuerySchema.safeParse(req.query);
    if (!p.success) return err(reply, 400, 'bad_request', 'invalid query');
    const f = p.data;
    const u = (req as Authed).user!;
    const rows = await d.db.payout.findMany({
      where: { winnerGithubId: u.githubId },
      include: { bounty: { select: { token: true, amount: true, feeBps: true, issueTitle: true } } },
      orderBy: { createdAt: 'desc' },
      take: f.limit + 1,
      ...(f.cursor ? { skip: 1, cursor: { id: BigInt(f.cursor) } } : {}),
    });
    const items = rows.slice(0, f.limit);
    return ser({ items, nextCursor: rows.length > f.limit ? items.at(-1)?.id : null });
  });
  app.get('/me/funded', authed(false), async (req) => {
    const p = paginationQuerySchema.safeParse(req.query);
    if (!p.success) return err(reply, 400, 'bad_request', 'invalid query');
    const f = p.data;
    const u = (req as Authed).user!;
    if (!u.wallet) return ser({ items: [], nextCursor: null });
    const rows = await d.db.bounty.findMany({
      where: { maintainer: u.wallet },
      orderBy: { id: 'desc' },
      include: { payouts: { where: { status: 'AWAITING_MAINTAINER' }, orderBy: { createdAt: 'desc' }, take: 1, select: { winnerAddress: true } } },
      take: f.limit + 1,
      ...(f.cursor ? { skip: 1, cursor: { id: BigInt(f.cursor) } } : {}),
    });
    const items = rows.slice(0, f.limit);
    return ser({ items, nextCursor: rows.length > f.limit ? items.at(-1)?.id : null });
  });

  app.get('/users/:login', async (req, reply) => {
    const u = await d.db.user.findFirst({ where: { githubLogin: { equals: (req.params as { login: string }).login, mode: 'insensitive' } } });
    if (!u) return err(reply, 404, 'not_found', 'user not found');

    const q = req.query as { limit?: string; cursor?: string };
    const limit = q.limit ? Math.min(Math.max(1, parseInt(q.limit, 10)), 50) : 20;
    const cursor = q.cursor ? (!/^\d{1,18}$/.test(q.cursor) ? undefined : q.cursor) : undefined;

    const paid = await d.db.payout.findMany({
      where: { winnerGithubId: u.githubId, status: 'CONFIRMED', bounty: { is: { repo: { is: { private: false } } } } },
      include: { bounty: { select: { id: true, token: true, amount: true, feeBps: true, issueTitle: true, issueUrl: true } } },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });

    const items = paid.slice(0, limit);

    const countResult = await d.db.payout.aggregate({
      where: { winnerGithubId: u.githubId, status: 'CONFIRMED', bounty: { is: { repo: { is: { private: false } } } } },
      _count: true,
      _min: { createdAt: true },
    });

    const allPayouts = await d.db.payout.findMany({
      where: { winnerGithubId: u.githubId, status: 'CONFIRMED', bounty: { is: { repo: { is: { private: false } } } } },
      include: { bounty: { select: { token: true, amount: true, feeBps: true } } },
    });

    const earnedByToken = new Map<string, bigint>();
    for (const p of allPayouts) {
      earnedByToken.set(p.bounty.token, (earnedByToken.get(p.bounty.token) ?? 0n) + net(BigInt(p.bounty.amount), p.bounty.feeBps));
    }

    return ser({
      login: u.githubLogin,
      avatarUrl: u.avatarUrl,
      paid: items.map((p) => ({ bounty: p.bounty, txHash: p.txHash })),
      earnedByToken: [...earnedByToken].map(([token, amount]) => ({ token, amount })),
      paidCount: countResult._count,
      firstPayoutAt: countResult._min.createdAt,
      nextCursor: paid.length > limit ? items.at(-1)?.id : null,
    });
  });
}
