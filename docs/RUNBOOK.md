# Runbook
- **Pause funding:** admin calls `pause`. Refund and resolve keep working.
- **Re-index:** For a full rebuild from chain events, run `pnpm reindex --from-ledger <N> --yes` (requires `--yes`; clears `Dispute`, `Payout`, `PullRequestBounty`, `Bounty`, and `IndexerCursor`, then replays events from ledger `N`). For a quick incremental restart from the retained window, delete the `IndexerCursor` row. Replays are safe (events are idempotent).
- **Retry a payout:** only when its stored tx hash is confirmed absent on chain; otherwise let the job check the hash.
- **Relayer key:** testnet from env; mainnet must be KMS/HSM. The relayer holds only XLM for fees and can only release opted-in bounties, bounded by the per-token max.
- **Restore DB:** daily backups with a tested restore are required before mainnet (not set up).

## Running the processes
- API: `pnpm --filter @skillescrow/api dev` (needs Postgres, Redis). Worker: `pnpm --filter @skillescrow/api worker` (indexer, webhook consumer, relayer when `RELAYER_SECRET` is set, alerts, reminders).
- Alerts go to `ALERT_WEBHOOK_URL` (once per message per hour). Set `ALERT_WEBHOOK_FORMAT` to match the receiver: `slack` posts `{ text }`, `discord` posts `{ content }` with mentions disabled, and `generic` (the default) posts `{ text, message, source }`. Discord ignores a `{ text }` body, so a Discord webhook needs `discord`.
- Health probes (API):
  - `GET /livez` is **liveness**. It checks the process only (always 200 while the server is up) and is not rate limited. Use it for restart decisions; an RPC blip or a lagging indexer must never restart a healthy API.
  - `GET /readyz` is **readiness**. It runs the dependency checks and returns 503 when the DB, RPC or Redis is down or the indexer is over 60 ledgers behind. Use it for traffic routing and alerting, never for restarts.
  - `GET /health` is kept as an alias of `/readyz` for existing monitors.
  - `render.yaml` defines only the worker, which serves no HTTP, so it has no health check path. The `Dockerfile` defines a `HEALTHCHECK` against `http://127.0.0.1:3001/livez`; when running the worker command from the same image, disable it (`--no-healthcheck` / `healthcheck.disable: true` in compose) or replace it with a worker-specific check. If the API is ever run as a Render web service, set `healthCheckPath: /livez`.
- Retry a failed payout from the admin page only when no tx hash is stored; otherwise verify the hash on chain first.
- Web: `API_INTERNAL_URL` is baked in at `next build`; rebuild when it changes.

## Prometheus metrics (issue #105)

The API serves `GET /metrics` in Prometheus text exposition format. It is **disabled** (HTTP 503) until a dedicated, randomly generated `METRICS_TOKEN` of at least 32 characters is configured **on the API process**. Never reuse session, webhook, or GitHub credentials for this purpose. Requests without the matching `Authorization: Bearer <token>` header return HTTP 401; the token must never appear in URL query strings.

Example (replace the placeholder with a secret loaded from a protected environment):

```sh
curl -fsS -H "Authorization: Bearer ${METRICS_TOKEN}" http://localhost:3001/metrics
```

Configure a protected Prometheus scrape job with an `authorization` bearer credential from your secrets manager. Restrict ingress to monitoring infrastructure, require HTTPS in production, and do **not** publish the endpoint through a publicly accessible token-less reverse proxy.

Metrics exposed:
- `skillescrow_indexer_lag_ledgers` (gauge): latest Soroban ledger minus the persisted `bounty_escrow` cursor; absent before the first cursor is created. `skillescrow_indexer_cursor_available` disambiguates unknown lag from zero lag.
- `skillescrow_payouts{status=...}` (gauge): live database counts for every payout state.
- `skillescrow_queue_jobs{queue=...,state=...}` (gauge): BullMQ waiting, active, delayed, and failed jobs for webhook and AI-review queues; no approximate local-process counters.
- `skillescrow_webhook_jobs_total{result=...}` (counter): worker attempts classified as success, ignored, or error.
- `skillescrow_ai_reviews_total{outcome=...}` (counter): review worker outcomes (`reviewed`, `cached`, `draft`, `closed`, `rate_limited`, `no_bounty`, `no_pr`, or `error`).
- `skillescrow_ai_review_verdicts{verdict=...}` (gauge): persisted review verdict distribution.
- `skillescrow_relayer_xlm_balance` (gauge, #314): XLM balance of the relayer account, as last read by the worker's alert pass (once a minute). The worker stores it in the same Redis hash (field `gauge:relayer_xlm_balance`); the sample is absent until a balance has been read, and keeps its last value if the worker stops or Horizon cannot be reached, so alert on its trend together with worker health. `RELAYER_MIN_XLM_ALERT` still raises the built-in alert; use this gauge to graph consumption or set your own thresholds, for example `skillescrow_relayer_xlm_balance < 100` or `predict_linear(skillescrow_relayer_xlm_balance[6h], 24 * 3600) < 50`.

The API reads counters written by the worker to a Redis hash (`skillescrow:metrics:jobs:v1`). Counters start at zero when this feature is deployed; a Redis flush/restore without persistence resets them, and Prometheus treats that as a counter reset. Retries count as **attempts**, not distinct deliveries. DB gauges persist across restarts. Scrapes fail with HTTP 503 when DB, Redis, or the Stellar RPC cannot be queried, rather than returning a misleading partial snapshot. Metrics labels use fixed enums only: no wallets, PR numbers, tx hashes, or other high-cardinality values are exported.

## Recovering missed GitHub webhooks
1. **Redeliver individual failed deliveries:**
   - Open the GitHub App settings -> **Advanced** -> **Recent Deliveries**.
   - Filter for failed (`4xx`/`5xx`) deliveries during the outage window and click **Redeliver**.
   - Redelivering is safe and idempotent: `WebhookDelivery` deduplicates by delivery ID (`X-GitHub-Delivery`).
2. **When to run the backfill instead:**
   - Run `pnpm --filter @skillescrow/api sync:installations` (implemented in `apps/api/src/github/backfill.ts`) when the outage exceeded GitHub's delivery retention window or when `installation` / `repository` events were missed in bulk.
3. **Confirm recovery:**
   - Query `SELECT count(*) FROM "WebhookDelivery" WHERE "processedAt" IS NULL OR error IS NOT NULL;` to verify no backlog remains.
   - Confirm `GET /health` returns HTTP `200` and newly added installations/repos appear in the `Installation` and `Repo` tables.

## Failed webhook jobs (dead-letter list, #317)
A delivery that GitHub sent successfully (HTTP 202) but whose worker job failed is **not** shown as failed in GitHub's Recent Deliveries, and GitHub redelivery does nothing for it: `WebhookDelivery` already holds its id, so the API answers it as a duplicate. Replay it from the queue instead.

- **What it is:** each job gets 5 attempts with exponential backoff (2 s base). A job lands in BullMQ's failed set only after all 5 fail. The newest 5000 are kept (`removeOnFail`), and `skillescrow_queue_jobs{queue="webhooks",state="failed"}` counts them.
- **List them:** `GET /admin/webhooks/failed?limit=100` (admin session; `limit` 1–500, default 100, newest first). Each entry has `deliveryId` (GitHub's `X-GitHub-Delivery`, also the job id), `event`, `error` (the last failure), `attemptsMade` and `failedAt`.
- **Replay one:** fix the cause first (GitHub App credentials, a DB migration, a code bug), then `POST /admin/webhooks/failed/<deliveryId>/retry` with the admin session and `x-csrf-token`. The job goes back to waiting under the same id with a fresh 5-attempt budget, so it cannot be queued twice. Every retry is written to `AuditLog` as `webhook.retry`. Responses: `404` unknown id (it may have aged out of the 5000), `409` the job is not in the failed list (it is already waiting, running or done), `503` no queue configured.
- A replay is the same as one more automatic attempt: the worker already re-runs a job up to 5 times, so a job that partly ran before failing gets no treatment it would not have had anyway.

The webhook route also rejects a request without an `X-Hub-Signature-256: sha256=…` header before reading its body (#318), and returns `413` for bodies above 25 MB, GitHub's own payload cap. GitHub's `ping` event (sent on install and from **Redeliver**) is answered `200 {"pong":true}` without being stored or queued (#319), so it never appears in the job metrics.

## Rotating the relayer key
1. **Drain in-flight `SUBMITTED` payouts first:**
   - Check for in-flight submissions: `SELECT id, "bountyId", "txHash" FROM "Payout" WHERE status = 'SUBMITTED';`.
   - Wait for the relayer loop to settle all `SUBMITTED` rows (count reaches `0`), or verify any lingering `txHash` on-chain before proceeding.
2. **Provision and fund the new relayer account:**
   - Generate a new Stellar keypair, fund it with XLM above `RELAYER_MIN_XLM_ALERT`, and register/authorize the new public key on the contract if required.
3. **Update `RELAYER_SECRET` and restart:**
   - Update `RELAYER_SECRET` in the worker environment and restart the worker process (`pnpm --filter @skillescrow/api worker`).
   - Verify worker logs show clean startup, `GET /health` returns `200`, and no `Relayer balance low` alert fires.
4. **Mainnet notes:**
   - `config.ts` rejects `RELAYER_SECRET` when `STELLAR_NETWORK=mainnet`. Mainnet deployments must use a KMS/HSM-backed signer and rotate the KMS key alias/version instead of an environment secret.

## Alerts

### <a id="alert-relayer-balance-low"></a>`Relayer balance low: <X> XLM (alert below <min>)`
- **What it means:** The relayer account's XLM fee balance dropped below `RELAYER_MIN_XLM_ALERT`.
- **Likely causes:** High payout volume depleting XLM fees, or `RELAYER_MIN_XLM_ALERT` threshold raised without topping up the account.
- **First actions:** Fund the relayer's Stellar address with XLM and verify the updated balance in Stellar Explorer / RPC.
- **When to escalate:** If balance drops unexpectedly fast (possible stuck retry loop or unauthorized usage), pause payouts and escalate to engineering.

### <a id="alert-payouts-failed"></a>`<N> payout(s) FAILED and need attention`
- **What it means:** One or more `Payout` rows are in `FAILED` status and will not retry automatically.
- **Likely causes:** Expired/invalid transaction, RPC outage, relayer sequence mismatch, or contract rejection.
- **First actions:** Inspect `lastError` and `txHash` in `/admin` or the `Payout` table. Confirm on-chain whether `txHash` already landed; only retry if absent on-chain.
- **When to escalate:** If multiple payouts fail with contract errors (`InvalidStatus`, authorization errors) or repeated RPC errors.

### <a id="alert-payout-gave-up"></a>`Payout for bounty <id> stopped retrying: gave up after <N> attempts: <last error>`
- **What it means:** The relayer failed this payout `PAYOUT_MAX_ATTEMPTS` times (default 12) with errors that looked transient, so it marked the payout `FAILED` with the last error instead of retrying every five minutes forever (#313). It also counts towards the `payout(s) FAILED` alert.
- **Likely causes:** A long RPC or Horizon outage, a relayer sequence or fee problem, or an error that is permanent but not recognised as a contract rejection.
- **First actions:** Read the last error. If the payout has a `txHash`, confirm on chain whether it landed (`/admin` will not retry it). Otherwise, once the cause is fixed, retry it from `/admin`, which re-queues it with its attempt count reset.
- **When to escalate:** Several payouts giving up with the same error, or any error that suggests the relayer key or contract configuration is wrong.

### <a id="alert-indexer-lag"></a>`Indexer is <N> ledgers behind`
- **What it means:** `latestLedger - IndexerCursor.ledger` stayed above `INDEXER_LAG_ALERT_LEDGERS` for `INDEXER_LAG_ALERT_MINUTES`. The defaults are 60 ledgers for 5 minutes.
- **Likely causes:** Worker process stopped/crashed, Stellar RPC rate limiting or downtime, or cursor fell outside RPC retention.
- **First actions:** Check worker logs and RPC health (`GET /health`). Restart the worker if stopped; if the cursor is outside retention, the indexer replays from the last stored ledger and alerts with the skipped ledger gap (see below).
- **When to escalate:** If lag continues growing despite a healthy worker and reachable RPC.

### <a id="alert-indexer-retention-gap"></a>`Indexer skipped <N> ledger(s) (<from> → <to>) outside RPC retention`
- **What it means:** The stored cursor and its ledger are both older than the RPC's retained window, so events in that range are missing from the DB cache. An `indexer.retention_gap` audit-log entry records the exact gap.
- **Likely causes:** Worker/RPC downtime longer than the RPC retention window, or a cursor left untouched for too long.
- **First actions:** Run `pnpm reindex --from-ledger <from>` from the `from` ledger in the alert to rebuild the cache from events. Verify the indexer cursor ledger catches up to the chain tip.
- **When to escalate:** If the gap contains bounty state changes that cannot be replayed (RPC no longer retains them) or if reindex cannot recover the range.

### <a id="alert-webhook-jobs-failed"></a>`Webhook queue has <N> failed job(s) (alert above <max>)`
- **What it means:** More than `WEBHOOK_FAILED_ALERT` (default 0) webhook jobs sit in BullMQ's failed set, i.e. they used all 5 attempts (#89). The worker reads the count every minute; the alert repeats at most once an hour while it stays above the threshold.
- **Likely causes:** GitHub App credentials missing or revoked, a DB migration not applied, or a code bug in a webhook handler.
- **First actions:** List them with `GET /admin/webhooks/failed` and read `error` (see [Failed webhook jobs](#failed-webhook-jobs-dead-letter-list-317)). Fix the cause, then replay each with `POST /admin/webhooks/failed/<deliveryId>/retry`.
- **When to escalate:** If replayed jobs fail again, or the count keeps growing after the fix.

### <a id="alert-webhook-backlog"></a>`Webhook queue has <N> job(s) waiting (alert above <max>)`
- **What it means:** More than `WEBHOOK_WAITING_ALERT` (default 500) webhook jobs are waiting to run (#89), so GitHub events are being handled late.
- **Likely causes:** The worker process is stopped or crash-looping, Redis is unreachable from the worker, or a burst of GitHub events larger than the worker can drain.
- **First actions:** Check that the worker is running and its logs; `skillescrow_queue_jobs{queue="webhooks",state="waiting"}` shows whether the backlog is draining. Restart or scale the worker.
- **When to escalate:** If the backlog keeps growing with a healthy worker.

### <a id="alert-disputes-overdue"></a>`<N> dispute(s) older than 36 h`
- **What it means:** One or more disputes in `requested` or `opened_onchain` state have been open for over 36 hours.
- **Likely causes:** Arbiter backlog, missing evidence from maintainer/contributor, or stalled on-chain `resolve` transaction.
- **First actions:** Review open disputes in `/admin`, inspect linked PRs/evidence, and notify the assigned arbiter.
- **When to escalate:** If the bounty deadline/refund window is approaching or the arbiter is unreachable.

### <a id="alert-refund-window-near"></a>`Bounty <id> has a merged PR (<status>) and its refund window is near`
- **What it means:** A bounty still `OPEN` on-chain has a merged PR with an unsettled payout (`PENDING_WALLET`, `AWAITING_MAINTAINER`, or `FAILED`) and its deadline is within 72 hours.
- **Likely causes:** Winner has not linked a Stellar wallet (`PENDING_WALLET`), maintainer has not signed a non-relayer release (`AWAITING_MAINTAINER`), or payout failed.
- **First actions:** Contact the contributor/maintainer (or check why relayer payout failed) so release completes before the maintainer can refund.
- **When to escalate:** Within 24 hours of deadline expiry if the contributor or maintainer is unresponsive and arbiter intervention is needed.
