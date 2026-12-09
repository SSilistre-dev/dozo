-- Additive: the previous release never reads this table. It belongs to the fork: it has no model
-- in schema.prisma and is read and written with SQL in packages/db/src/dozo-chat-allows.ts.

-- What a member allowed with "Allow in this chat" on an approval card: the tool, site or
-- connection tool that card's "Always allow" would have saved, for that member's later runs in
-- that one chat. It is no approval rule: Settings never lists it. Deleting the chat takes its rows,
-- archiving it deletes them (apps/api/src/dozo-bot-chats-store.ts), and leaving the Space takes the
-- member's rows there.
CREATE TABLE "dozo_chat_allows" (
  "threadId" TEXT NOT NULL REFERENCES "threads"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "matchKind" TEXT NOT NULL CHECK ("matchKind" IN ('tool', 'site', 'connection_tool')),
  "matchValue" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("threadId", "userId", "matchKind", "matchValue"),
  FOREIGN KEY ("spaceId", "userId") REFERENCES "space_members"("spaceId", "userId") ON DELETE CASCADE
);

CREATE INDEX "dozo_chat_allows_spaceId_userId_idx" ON "dozo_chat_allows"("spaceId", "userId");

-- Rows of the Space: a member who archives a chat deletes every member's rows in it.
ALTER TABLE "dozo_chat_allows" ENABLE ROW LEVEL SECURITY;
CREATE POLICY dozo_chat_allows_tenant ON "dozo_chat_allows"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY dozo_chat_allows_system ON "dozo_chat_allows"
  USING ((SELECT app_rls_bypass()));
