ALTER TABLE "AiReview" ADD COLUMN "bountyId" BIGINT;
ALTER TABLE "AiReview" ADD COLUMN "promptVersion" TEXT NOT NULL DEFAULT '2026-11-02';

CREATE INDEX "AiReview_bountyId_idx" ON "AiReview"("bountyId");
DROP INDEX "AiReview_prId_headSha_key";
CREATE UNIQUE INDEX "AiReview_prId_headSha_bountyId_key" ON "AiReview"("prId", "headSha", "bountyId");

ALTER TABLE "AiReview" ADD CONSTRAINT "AiReview_bountyId_fkey"
  FOREIGN KEY ("bountyId") REFERENCES "Bounty"("id") ON DELETE SET NULL ON UPDATE CASCADE;
