-- #91: the "fund this bounty" comment is edited once its link is used or expires.
-- "commentState" records which final text the comment shows (funded, expired, superseded,
-- or gone when the comment no longer exists), so each comment is edited at most once.
ALTER TABLE "FundingIntent" ADD COLUMN "commentState" TEXT;
-- #92: set when a newer /bounty from the same requester replaced this link.
ALTER TABLE "FundingIntent" ADD COLUMN "supersededAt" TIMESTAMP(3);

-- Links that were already used or expired before this change are left as they are: editing
-- every historical comment on the first sweep would flood the GitHub API with no benefit.
UPDATE "FundingIntent" SET "commentState" = 'untracked' WHERE "usedAt" IS NOT NULL OR "expiresAt" <= NOW();

CREATE INDEX "FundingIntent_commentState_idx" ON "FundingIntent"("commentState");
