import { createErrorReporter, type ErrorReporter } from './reporter';
import { createStoreTransport } from './sentry-transport';
import { stellarNetwork } from '../network';

/**
 * The app-wide reporter. Reporting is off unless NEXT_PUBLIC_ERROR_REPORTING_DSN is set at build
 * time. With no DSN, calls do nothing and nothing is sent.
 */
const dsn = process.env.NEXT_PUBLIC_ERROR_REPORTING_DSN;

export const reporter: ErrorReporter = createErrorReporter({
  dsn,
  release: process.env.NEXT_PUBLIC_RELEASE,
  environment: stellarNetwork().name,
  transport: createStoreTransport(dsn),
});

export type { ErrorReporter } from './reporter';
