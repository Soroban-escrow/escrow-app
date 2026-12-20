-- #324 added these to the schema without a migration, so every query that loads AiReview
-- (including GET /bounties/:id, changed below) failed with P2022. IF NOT EXISTS keeps this safe
-- on databases where they were added by hand.
ALTER TABLE "AiReview" ADD COLUMN IF NOT EXISTS "diffTruncated" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AiReview" ADD COLUMN IF NOT EXISTS "diffExcluded" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- #97: the bounty page and the PR comment share one ranking (rankPrs). Both inputs it needs
-- beyond the review itself are now stored: when the PR was opened, and the CI conclusion the
-- review saw. Older rows stay NULL and rank as "no CI" / "submitted last".
ALTER TABLE "PullRequest" ADD COLUMN "createdAt" TIMESTAMP(3);
ALTER TABLE "AiReview" ADD COLUMN "ciConclusion" TEXT;
