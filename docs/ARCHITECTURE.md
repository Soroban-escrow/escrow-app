# Architecture

```
GitHub ──webhook──▶ API (Fastify) ──▶ Postgres ◀── worker (indexer + BullMQ + relayer + alerts/reminders) ◀── Stellar RPC ◀── bounty_escrow
                        │                                                                                      ▲
                        └── /bounties, /fund/[intentId], /me, /admin (Next.js web)                             └── relayer release (signed by relayer key)
```

- **Chain is the source of truth for money.** The DB is a cache rebuilt from contract events (`apps/api/src/indexer`). Payout code re-reads the chain before every decision.
- **AI is advisory.** `src/ai/` is never imported by `payouts/` or `chain/` (enforced by a test).
- **Status changes come only from the indexer.** Handlers create intents, PR links and payouts; bounty status follows chain events.

## Payout status lifecycle

The payout row is created when the first eligible merged PR is observed. The worker then advances it only after re-reading the on-chain bounty, while the indexer is responsible for confirming a release. A split release can create more than one `BountyRecipient` row; a `claimed` event marks the corresponding recipient and follows the same confirmation path.

```mermaid
stateDiagram-v2
    [*] --> PENDING_WALLET: merged PR creates payout
    PENDING_WALLET --> QUEUED: winner wallet linked and relayer allowed
    PENDING_WALLET --> AWAITING_MAINTAINER: wallet linked, relayer disabled
    QUEUED --> SUBMITTED: relayer submits release
    SUBMITTED --> CONFIRMED: tx succeeds / release event indexed
    AWAITING_MAINTAINER --> CONFIRMED: maintainer signs and release indexed
    QUEUED --> FAILED: contract rejection or max attempts
    SUBMITTED --> FAILED: failed tx or exhausted retries
    FAILED --> QUEUED: admin retry of a retryable payout
```

`PENDING_WALLET` is entered by a merged PR and remains until the contributor links a wallet. `QUEUED` is consumed by the relayer; `SUBMITTED` records the transaction hash before waiting, making a restart safe. `CONFIRMED` is set after a successful transaction or when the indexer sees `released`, `released_split`, or `claimed`. `AWAITING_MAINTAINER` is the manual-signature path. `FAILED` is terminal for contract rejections and after the maximum attempts, except that an administrator may retry an explicitly retryable failure.

Transient relayer errors retain the payout row and increment `attempts`; the worker stores `nextAttemptAt` so backoff survives restarts. The relayer loop does not submit rows whose `nextAttemptAt` is in the future. An administrator should retry only rows whose failure is known to be transient or whose on-chain state has been checked; never retry a row with an unknown submitted transaction without first checking the chain.

## Modules (`apps/api/src`)
`chain` wrapper over the generated client · `indexer` decode/apply/poll · `payouts` merge-to-payout state machine and relayer job (behind ports) · `github` webhook signature, `/bounty` commands, PR tracking, criteria, card sync, installation backfill · `auth` GitHub OAuth + sessions, CSRF, SEP-53 wallet linking · `ai` prompt, schema, review, ranking, Anthropic adapter · `worker` BullMQ webhook queue, `review-queue`, indexer/relayer loops · `ops` `alerts` and `reminders` · `routes` HTTP API (`/bounties`, `/fund`, `/admin`, `/auth`, `/health`) · `apps/web` Next.js pages.

## Pinned versions
Rust 1.99.1, soroban-sdk 29.0.1, stellar CLI 28.1.0, Node 26.13, pnpm 12.16.1, Prisma 7.10.1 (npm `latest` is an 8.0 RC), @stellar/stellar-sdk 16.4.1 (matches the generated client), Next 16, React 19.

## Contract Errors & Compile-Time Safety
Contract errors (codes 1-17) are generated from the contract spec into `@skillescrow/contract-client`. `apps/web/src/lib/errors.ts` enforces exhaustiveness using `Record<ContractErrorName, string>`, so adding a new error to the contract requires user-facing text and fails `pnpm typecheck` if omitted. Raw numeric formats (e.g. `Error(Contract, #13)`) are mapped to the same text.

## Shared Money Maths & Canonical Vectors
`packages/shared` encapsulates money maths, basis points (`BPS = 10_000n`), fee and split calculation, and decimal conversions. Canonical test vectors are codified in `packages/shared/fee-vectors.json` and validated by unit and property-based test suites (`fast-check`). Cross-repository parity across TypeScript UI, Rust backend, and the Soroban Rust contract is enforced by automated test assertion against this canonical vector suite.

## Remaining production-readiness items
All core application modules (BullMQ worker, review queue, relayer, GitHub OAuth & card sync, funding/admin pages, alerts, and reminders) are implemented. See [PROGRESS.md](PROGRESS.md) for remaining operational/human prerequisites (mainnet KMS signer, admin multisig, external audit, 7-day staging soak, tested DB restore, and live `ANTHROPIC_API_KEY` evaluation).
