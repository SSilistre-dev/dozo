-- Additive: the previous release never reads this table. It belongs to the fork: it has no model
-- in schema.prisma and is read and written with SQL in packages/db/src/dozo-bot-trust.ts.

-- How a bot's tool calls are approved, set by its owner. No row is the default: the member's own
-- approval mode decides. "always_ask" asks every member before anything that changes something and
-- ignores allow rules; "trusted" runs the owner's own calls without asking, except what a block rule
-- or the Space's policy refuses. "userId" is who set it: "trusted" counts only while that person
-- still owns the bot, so a bot passed to someone else is not trusted for them.
CREATE TABLE "dozo_bot_trust" (
  "botId" TEXT NOT NULL PRIMARY KEY REFERENCES "bots"("id") ON DELETE CASCADE,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "level" TEXT NOT NULL CHECK ("level" IN ('always_ask', 'trusted')),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "dozo_bot_trust" ENABLE ROW LEVEL SECURITY;
CREATE POLICY dozo_bot_trust_tenant ON "dozo_bot_trust"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY dozo_bot_trust_system ON "dozo_bot_trust"
  USING ((SELECT app_rls_bypass()));
