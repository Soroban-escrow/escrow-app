import type { ReportEvent } from './reporter';

/**
 * Sends scrubbed events to a Sentry-compatible server using the legacy store endpoint, so no
 * vendor SDK is bundled. GlitchTip accepts the same format.
 */

export interface StoreTarget {
  /** Store endpoint for the project. */
  url: string;
  /** Public key from the DSN, sent in the auth header. Not a secret. */
  publicKey: string;
}

/** Parses https://<publicKey>@<host>/<projectId>. Returns null for anything else. */
export function parseDsn(dsn: string): StoreTarget | null {
  let parsed: URL;
  try {
    parsed = new URL(dsn);
  } catch {
    return null;
  }
  const projectId = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/').pop() ?? '';
  if (parsed.protocol !== 'https:' || !parsed.username || !/^\d+$/.test(projectId)) return null;
  return { url: `${parsed.protocol}//${parsed.host}/api/${projectId}/store/`, publicKey: parsed.username };
}

function eventId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, '');
}

/** The store payload for one scrubbed event. */
export function toStorePayload(event: ReportEvent): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    event_id: eventId(),
    timestamp: new Date().toISOString(),
    platform: 'javascript',
    logger: 'skillescrow-web',
    level: event.level,
    message: event.message,
    tags: event.tags,
    extra: { ...event.extra, ...(event.stack ? { stack: event.stack } : {}) },
    contexts: event.contexts,
  };
  if (event.release) payload.release = event.release;
  if (event.environment) payload.environment = event.environment;
  if (event.level === 'error') {
    payload.exception = { values: [{ type: event.name ?? 'Error', value: event.message }] };
  }
  return payload;
}

/** A transport for the DSN, or undefined when the DSN is missing or invalid (reporting stays off). */
export function createStoreTransport(
  dsn: string | undefined,
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args),
): ((event: ReportEvent) => Promise<void>) | undefined {
  const target = dsn ? parseDsn(dsn) : null;
  if (!target) return undefined;
  return async (event) => {
    await fetchImpl(target.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${target.publicKey}, sentry_client=skillescrow-web/1.0`,
      },
      body: JSON.stringify(toStorePayload(event)),
      keepalive: true,
    });
  };
}
