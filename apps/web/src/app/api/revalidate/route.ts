import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { parseRevalidateTags } from '@/lib/revalidate-tags';
import { verifyRevalidateRequest } from '@/lib/revalidation-signature';

/** Accepted signatures and the time each was accepted, pruned by the verifier. */
const seen = new Map<string, number>();

/**
 * Purges cached public reads. Called by the API after a bounty changes state. The request must be
 * signed with REVALIDATE_SECRET; see apps/web/src/lib/revalidation-signature.ts for the format.
 */
export async function POST(request: Request) {
  const body = await request.text();
  const verdict = verifyRevalidateRequest({
    body,
    timestamp: request.headers.get('x-revalidate-timestamp'),
    signature: request.headers.get('x-revalidate-signature'),
    secret: process.env.REVALIDATE_SECRET,
    nowSeconds: Math.floor(Date.now() / 1000),
    seen,
  });
  if (!verdict.ok) {
    const status = verdict.reason === 'missing_secret' ? 503 : 401;
    return NextResponse.json({ error: verdict.reason }, { status });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const tags = parseRevalidateTags(parsed);
  if (!tags) return NextResponse.json({ error: 'invalid_tags' }, { status: 400 });

  for (const tag of tags) revalidateTag(tag, 'max');
  return NextResponse.json({ revalidated: tags });
}
