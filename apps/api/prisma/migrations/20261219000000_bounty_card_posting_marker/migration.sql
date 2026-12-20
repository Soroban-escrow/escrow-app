-- #96: the card is posted outside any transaction. A refresh first claims this marker with a
-- single conditional UPDATE, so only one worker posts the card; a marker older than the lease
-- (a worker that died mid-post) can be claimed again.
ALTER TABLE "Bounty" ADD COLUMN "cardPostingAt" TIMESTAMP(3);
