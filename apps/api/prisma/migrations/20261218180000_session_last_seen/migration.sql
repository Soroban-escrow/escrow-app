-- #320 added these to the schema without a migration; IF NOT EXISTS makes this safe either way.
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "ipPrefix" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "userAgent" TEXT NOT NULL DEFAULT '';
-- #321: last use of the session, shown on the Account page. Existing rows start at their creation time.
ALTER TABLE "Session" ADD COLUMN "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "Session" SET "lastSeenAt" = "createdAt";
