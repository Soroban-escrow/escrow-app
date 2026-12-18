import type { Metadata } from 'next';
import { money, type apiGetResult } from './api';

export interface BountyMetaFields {
  issueTitle: string;
  issueNumber: number;
  repo: { fullName: string };
  amount: string;
  token: string;
}

type Result = Awaited<ReturnType<typeof apiGetResult<BountyMetaFields>>>;

/**
 * Page metadata for a bounty (#361). A 404 and an outage are different: an outage gets a neutral title and
 * is marked non-indexable, so search engines and link previews do not cache "not found" for a live bounty.
 */
export function bountyMetadata(id: string, result: Result): Metadata {
  if (result.kind === 'not_found') return { title: 'Bounty not found · SkillEscrow' };
  if (result.kind === 'unavailable') {
    return { title: 'Bounty · SkillEscrow', robots: { index: false, follow: false } };
  }
  const b = result.data;
  const title = b.issueTitle || `Issue #${b.issueNumber}`;
  return {
    title: `${title} · SkillEscrow`,
    description: `${b.repo.fullName} · ${money(b.amount, b.token)} bounty on Stellar.`,
    openGraph: { title, description: `${b.repo.fullName} bounty on Stellar.`, type: 'article', images: [`/b/${encodeURIComponent(id)}/opengraph-image`] },
    twitter: { card: 'summary_large_image', title, description: `${b.repo.fullName} bounty on Stellar.` },
  };
}
