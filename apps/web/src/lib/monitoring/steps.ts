import type { ErrorReporter } from './reporter';

export type WalletStep = 'connect' | 'sign';

/**
 * A `WalletUxError` is an expected, user-facing outcome (for example the user closed the prompt).
 * It is matched by name, not by class, so this module does not import the client-only wallet code
 * and can be used from server components.
 */
export function isExpectedWalletOutcome(error: unknown): boolean {
  return error instanceof Error && error.name === 'WalletUxError';
}

/**
 * Runs one wallet step and reports an unexpected failure tagged with that step. Expected outcomes
 * are not reported. The error is rethrown in every case, so callers behave exactly as before.
 */
export async function withWalletStep<T>(
  step: WalletStep,
  run: () => Promise<T>,
  report: ErrorReporter,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isExpectedWalletOutcome(error)) {
      report.captureException(error, { tags: { step, area: 'wallet' } });
    }
    throw error;
  }
}

/** The route a request belongs to, with identifiers replaced, so events group and stay anonymous. */
export function routeOf(path: string): string {
  return path
    .split('?')[0]
    .replace(/^\/bounties\/[^/]+/, '/bounties/:id')
    .replace(/^\/users\/[^/]+/, '/users/:login');
}
