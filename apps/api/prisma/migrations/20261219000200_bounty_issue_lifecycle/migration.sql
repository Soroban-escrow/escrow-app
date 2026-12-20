-- #95: what happened to a bountied issue on GitHub.
-- issueClosedAt: the issue was closed (or deleted) without a merged linked PR; the card and the
-- bounty page say the funds stay in escrow until the refund window. Cleared on reopen.
-- issueMovedTo: the issue was transferred; the new issue URL. issueUrl keeps the original.
ALTER TABLE "Bounty" ADD COLUMN "issueClosedAt" TIMESTAMP(3);
ALTER TABLE "Bounty" ADD COLUMN "issueMovedTo" TEXT;
