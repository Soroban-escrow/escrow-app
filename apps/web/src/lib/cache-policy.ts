/**
 * Caching policy for server-side reads of the public API.
 *
 * `public` reads are cached in the Next.js data cache with a short revalidation period and tags,
 * so a status change can purge them. `private` reads (the default) are never cached.
 *
 * Only public reads with a known path shape are cached. Any other path is `no-store`, so an
 * unclassified request is never shared between users. Public reads never carry cookies or
 * other request headers, so no per-user data can enter the shared cache.
 */

export type ReadScope = 'public' | 'private';

export interface CachePlan {
  cache?: 'no-store';
  next?: { revalidate: number; tags: string[] };
}

export const LIST_REVALIDATE_SECONDS = 15;
export const DETAIL_REVALIDATE_SECONDS = 15;
export const CONFIG_REVALIDATE_SECONDS = 300;

export function cachePlanFor(path: string, scope: ReadScope): CachePlan {
  if (scope !== 'public') return { cache: 'no-store' };

  const pathname = path.split('?')[0];
  if (pathname === '/bounties') {
    return { next: { revalidate: LIST_REVALIDATE_SECONDS, tags: ['bounties'] } };
  }
  const detail = /^\/bounties\/([^/]+)$/.exec(pathname);
  if (detail) {
    const id = decodeURIComponent(detail[1]);
    return { next: { revalidate: DETAIL_REVALIDATE_SECONDS, tags: ['bounties', `bounty:${id}`] } };
  }
  if (pathname === '/config' || pathname === '/filters') {
    return { next: { revalidate: CONFIG_REVALIDATE_SECONDS, tags: ['config'] } };
  }
  // An unrecognised public path is not cached: a guessed policy could share the wrong data.
  return { cache: 'no-store' };
}
