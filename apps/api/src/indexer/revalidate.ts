import { createHmac } from 'node:crypto';

/**
 * Tells the web app to purge cached public reads after a bounty changes state.
 *
 * Runs after the indexer's transaction has committed, so a purge never sees uncommitted state.
 * It never throws: a failed purge only means a cached page is stale until its revalidate period
 * ends, and indexing must not depend on the web app being reachable.
 */

export const MIN_REVALIDATE_SECRET_LENGTH = 32;

export interface RevalidateTarget {
  /** Base URL of the web app, for example https://app.example.com. */
  url: string;
  secret: string;
}

export interface NotifyOptions {
  fetch?: typeof fetch;
  now?: () => number;
  log?: (msg: string, extra?: unknown) => void;
}

/** Tags for one bounty: the list it appears in and its own detail page. */
export function revalidationTagsFor(bountyId: bigint | string): string[] {
  return ['bounties', `bounty:${String(bountyId)}`];
}

/** HMAC-SHA256 over `${timestamp}.${body}`, hex. Must match apps/web/src/lib/revalidation-signature.ts. */
export function signRevalidation(body: string, timestamp: number, secret: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/** Reads the target from the environment. Returns undefined, which disables purging, when unset or weak. */
export function revalidateTargetFromEnv(env: NodeJS.ProcessEnv): RevalidateTarget | undefined {
  const url = env.REVALIDATE_URL?.trim();
  const secret = env.REVALIDATE_SECRET ?? '';
  if (!url || secret.length < MIN_REVALIDATE_SECRET_LENGTH) return undefined;
  return { url, secret };
}

export async function notifyWebRevalidate(
  target: RevalidateTarget,
  tags: string[],
  options: NotifyOptions = {},
): Promise<boolean> {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  const body = JSON.stringify({ tags });
  const timestamp = Math.floor(now() / 1000);
  try {
    const res = await doFetch(`${target.url.replace(/\/+$/, '')}/api/revalidate`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-revalidate-timestamp': String(timestamp),
        'x-revalidate-signature': signRevalidation(body, timestamp, target.secret),
      },
      body,
    });
    if (!res.ok) {
      options.log?.('web revalidation rejected', { status: res.status, tags });
      return false;
    }
    return true;
  } catch (error) {
    options.log?.('web revalidation failed', { message: error instanceof Error ? error.message : String(error), tags });
    return false;
  }
}
