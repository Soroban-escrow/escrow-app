-- #296: Add onDelete: Cascade to Session and WalletChallenge relations to User
-- This allows deleting a user without foreign key constraint violations

-- Drop existing foreign key constraints
ALTER TABLE "Session" DROP CONSTRAINT "Session_userId_fkey";
ALTER TABLE "WalletChallenge" DROP CONSTRAINT "WalletChallenge_userId_fkey";

-- Add new foreign key constraints with onDelete: Cascade
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WalletChallenge" ADD CONSTRAINT "WalletChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
