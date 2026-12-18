import { scrubEvent } from './scrub';

/**
 * Error reporting behind a small interface, so the vendor can be replaced.
 *
 * With no DSN, or no transport, the reporter is a no-op: nothing is sent and no vendor code is
 * loaded. Every event passes through `scrubEvent` before the transport sees it.
 */

export type Tags = Record<string, string>;

export interface ReportContext {
  tags?: Tags;
  extra?: Record<string, unknown>;
}

export interface ErrorReporter {
  captureException(error: unknown, context?: ReportContext): void;
  captureMessage(message: string, context?: ReportContext): void;
  setContext(key: string, value: Record<string, unknown>): void;
}

export interface ReportEvent {
  message: string;
  name?: string;
  stack?: string;
  level: 'error' | 'info';
  tags: Tags;
  extra: Record<string, unknown>;
  contexts: Record<string, Record<string, unknown>>;
  release?: string;
  environment?: string;
}

export interface ReporterConfig {
  dsn?: string;
  release?: string;
  environment?: string;
  /** Delivers one scrubbed event to the vendor. Errors it throws are swallowed. */
  transport?: (event: ReportEvent) => Promise<void> | void;
}

export const noopReporter: ErrorReporter = {
  captureException: () => undefined,
  captureMessage: () => undefined,
  setContext: () => undefined,
};

export function createErrorReporter(config: ReporterConfig): ErrorReporter {
  if (!config.dsn || !config.transport) return noopReporter;
  const transport = config.transport;
  const contexts: Record<string, Record<string, unknown>> = {};

  const send = (event: Omit<ReportEvent, 'contexts' | 'release' | 'environment'>) => {
    const scrubbed = scrubEvent({
      ...event,
      contexts,
      release: config.release,
      environment: config.environment,
    });
    try {
      Promise.resolve(transport(scrubbed)).catch(() => undefined);
    } catch {
      // Reporting must never break the page that is reporting the error.
    }
  };

  return {
    captureException(error, context) {
      const err = error instanceof Error ? error : new Error(String(error));
      send({
        message: err.message,
        name: err.name,
        stack: err.stack,
        level: 'error',
        tags: context?.tags ?? {},
        extra: context?.extra ?? {},
      });
    },
    captureMessage(message, context) {
      send({ message, level: 'info', tags: context?.tags ?? {}, extra: context?.extra ?? {} });
    },
    setContext(key, value) {
      contexts[key] = value;
    },
  };
}
