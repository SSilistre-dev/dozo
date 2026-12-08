-- Additive: the previous release never reads this table. It belongs to the fork: it has no model
-- in schema.prisma and is read and written with SQL in packages/db/src/dozo-queued-messages.ts.

-- A message its writer queued in a bot's chat while a turn ran. It is not in the chat yet: when
-- the chat's turns end it becomes a message there and the next turn, lowest position first.
-- Its text is sealed with the Space's content key, as a message's is.
CREATE TABLE "dozo_queued_messages" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE,
  "threadId" TEXT NOT NULL REFERENCES "threads"("id") ON DELETE CASCADE,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "text" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "dozo_queued_messages_thread_bot_idx"
  ON "dozo_queued_messages"("threadId", "botId", "position");

ALTER TABLE "dozo_queued_messages" ENABLE ROW LEVEL SECURITY;
CREATE POLICY dozo_queued_messages_tenant ON "dozo_queued_messages"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY dozo_queued_messages_system ON "dozo_queued_messages"
  USING ((SELECT app_rls_bypass()));
