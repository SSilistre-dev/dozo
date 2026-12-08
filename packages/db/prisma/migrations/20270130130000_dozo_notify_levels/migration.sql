-- Additive: the previous release never reads these tables. Both belong to the fork: they have no
-- model in schema.prisma and are read and written with SQL in
-- packages/adapters/src/notifications/dozo-notify-levels.ts. They hold only choices and a token
-- digest, so no row-level policy applies.

-- A bot that notifies only when someone is needed (a question, an approval, a takeover or a
-- failure): replies are not announced. Only counts while the bot's "notifyOnFinish" is on.
CREATE TABLE "dozo_bot_notify_needed" (
  "botId" TEXT NOT NULL PRIMARY KEY REFERENCES "bots"("id") ON DELETE CASCADE,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- How much one of an account's phones is pushed, by the digest of its Expo push token. No row
-- means everything.
CREATE TABLE "dozo_push_device_levels" (
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "tokenDigest" TEXT NOT NULL,
  "level" TEXT NOT NULL CHECK ("level" IN ('needed', 'off')),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("userId", "tokenDigest")
);
