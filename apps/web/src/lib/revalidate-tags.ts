/**
 * Tags a signed revalidation request may purge. Anything else is rejected, so a valid signature
 * cannot be used to clear arbitrary cache entries.
 */

const TAG = /^(bounties|config|bounty:[A-Za-z0-9_-]{1,64})$/;
const MAX_TAGS = 50;

/** The tags in a parsed JSON body, or null when the body is not a valid request. */
export function parseRevalidateTags(value: unknown): string[] | null {
  if (typeof value !== 'object' || value === null || !Array.isArray((value as { tags?: unknown }).tags)) return null;
  const tags = (value as { tags: unknown[] }).tags;
  if (tags.length === 0 || tags.length > MAX_TAGS) return null;
  if (!tags.every((tag): tag is string => typeof tag === 'string' && TAG.test(tag))) return null;
  return [...new Set(tags as string[])];
}
