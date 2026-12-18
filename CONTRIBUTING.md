# Contributing Guide

Thank you for contributing to the escrow app.

## Setup

1. Install dependencies:
   ```bash
   pnpm install
   ```

2. Copy the environment template:
   ```bash
   cp .env.example .env
   ```

3. Configure your `.env` file with the required values.

4. Run database migrations:
   ```bash
   cd apps/api
   pnpm prisma migrate dev
   ```

## Development

Start the development servers:

```bash
pnpm dev
```

## Testing

Run the test suite:

```bash
pnpm test
```

Run type checking:

```bash
pnpm typecheck
```

Run linting:

```bash
pnpm lint
```

Check formatting:

```bash
pnpm format-check
```

Dependency security checks run in CI with `pnpm audit --prod --audit-level=high`.
The weekly scheduled workflow is the source of truth for newly disclosed issues. Any temporary exception must be added to `.pnpm-audit-allowlist.json` with the advisory identifier, affected dependency, maintainer-approved reason, and ISO expiry date; expired entries must be removed rather than renewed silently.

The Dockerfile pins both Node base stages by digest. Dependabot opens weekly digest updates for the Docker ecosystem; review the tag comment and rebuild the image before merging. Local Compose runs the API with a read-only root filesystem, a writable `/tmp` tmpfs, dropped capabilities, and `no-new-privileges`.

## Architecture Principles

### Chain is Truth, AI is Advisory

This application integrates blockchain state and AI-based review. Follow these rules strictly:

- **Chain is the source of truth**: All payout decisions, fund movements, and state transitions must be anchored in on-chain data.
- **AI is advisory only**: AI reviews and recommendations inform decisions but never directly trigger payouts or modify blockchain state.
- **Verification required**: AI outputs must be validated against chain state before any financial action.

Any changes to `payouts/`, `chain/`, or `auth/` directories require careful review due to their critical role in financial operations.

## Pull Requests

- Write clear commit messages describing what changed and why.
- Reference related issues using `#issue-number`.
- Ensure all tests pass before submitting.
- Keep PRs focused on a single concern when possible.

## Code Review

Changes to sensitive paths require approval from code owners:

- `apps/api/src/payouts/` - Payout processing logic
- `apps/api/src/chain/` - Blockchain integration
- `apps/api/src/auth/` - Authentication and authorization

See `.github/CODEOWNERS` for details.
