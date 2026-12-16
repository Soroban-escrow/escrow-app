import type { Metadata } from 'next';
import { apiGetResult, money } from '../../../lib/api';

export interface BountyMetadataSummary {
  issueTitle: string;
  issueNumber: number;
  repo: { fullName: string };
  amount: string;
  token: string;
}

/** Builds page metadata for a bounty, distinguishing 404 from API outages. */
export async function buildBountyMetadata(id: string): Promise<Metadata> {
  const response = await apiGetResult<BountyMetadataSummary>(`/bounties/${encodeURIComponent(id)}`);
  if (response.kind === 'not_found') return { title: 'Bounty not found · SkillEscrow' };
  if (response.kind === 'unavailable') {
    return {
      title: 'Bounty · SkillEscrow',
      robots: { index: false, follow: false },
    };
  }
  const b = response.data;
  const title = b.issueTitle || `Issue #${b.issueNumber}`;
  return {
    title: `${title} · SkillEscrow`,
    description: `${b.repo.fullName} · ${money(b.amount, b.token)} bounty on Stellar.`,
    openGraph: { title, description: `${b.repo.fullName} bounty on Stellar.`, type: 'article', images: [`/b/${encodeURIComponent(id)}/opengraph-image`] },
    twitter: { card: 'summary_large_image', title, description: `${b.repo.fullName} bounty on Stellar.` },
  };
}
