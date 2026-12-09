-- Additive: the previous release never reads this table. It belongs to the fork: it has no model
-- in schema.prisma and is read and written with SQL in packages/db/src/dozo-group-leaders.ts.

-- A group's leader: the member a message naming nobody reaches alone. No key to
-- chat_group_members: editing a group's members deletes and recreates every member row, which
-- would take the leader with it. A leader that is no longer an active member is ignored on read.
-- Deleting the group or the bot takes the row.
CREATE TABLE "dozo_group_leaders" (
  "groupId" TEXT PRIMARY KEY REFERENCES "chat_groups"("id") ON DELETE CASCADE,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE,
  "spaceId" TEXT NOT NULL,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "dozo_group_leaders_botId_idx" ON "dozo_group_leaders"("botId");

-- Rows of the Space: every member of the Space may change a group.
ALTER TABLE "dozo_group_leaders" ENABLE ROW LEVEL SECURITY;
CREATE POLICY dozo_group_leaders_tenant ON "dozo_group_leaders"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY dozo_group_leaders_system ON "dozo_group_leaders"
  USING ((SELECT app_rls_bypass()));
