-- A preference for the main chat, never a grant or a copy of a site's session.
-- Losing the pairing leaves an unavailable choice until the owner changes it.
CREATE TABLE "dozo_browser_choices" (
  "threadId" TEXT PRIMARY KEY REFERENCES "threads"("id") ON DELETE CASCADE,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "deviceId" TEXT REFERENCES "user_devices"("id") ON DELETE SET NULL,
  FOREIGN KEY ("spaceId", "userId") REFERENCES "space_members"("spaceId", "userId") ON DELETE CASCADE
);

CREATE INDEX "dozo_browser_choices_deviceId_idx" ON "dozo_browser_choices"("deviceId");
CREATE INDEX "dozo_browser_choices_botId_idx" ON "dozo_browser_choices"("botId");
CREATE INDEX "dozo_browser_choices_spaceId_userId_idx" ON "dozo_browser_choices"("spaceId", "userId");

ALTER TABLE "dozo_browser_choices" ENABLE ROW LEVEL SECURITY;
CREATE POLICY dozo_browser_choices_tenant ON "dozo_browser_choices"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY dozo_browser_choices_system ON "dozo_browser_choices"
  USING ((SELECT app_rls_bypass()));
