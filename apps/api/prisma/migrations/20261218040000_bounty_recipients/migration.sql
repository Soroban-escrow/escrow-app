CREATE TABLE "BountyRecipient" (
  "id" TEXT NOT NULL,
  "bountyId" BIGINT NOT NULL,
  "address" TEXT NOT NULL,
  "amount" DECIMAL(39,0) NOT NULL,
  "claimed" BOOLEAN NOT NULL DEFAULT false,
  "eventId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BountyRecipient_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BountyRecipient_bountyId_fkey" FOREIGN KEY ("bountyId") REFERENCES "Bounty"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "BountyRecipient_eventId_key" ON "BountyRecipient"("eventId");
CREATE INDEX "BountyRecipient_bountyId_idx" ON "BountyRecipient"("bountyId");
