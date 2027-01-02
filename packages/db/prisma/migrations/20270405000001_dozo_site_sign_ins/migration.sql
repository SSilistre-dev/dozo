-- Additive: the previous release never reads these tables. They belong to the fork: no model in
-- schema.prisma, read and written with SQL in packages/adapters/src/dozo-signed-in-sites.ts. Like
-- dozo_browser_consents only the server reads them, so they have no row policy. Written only while
-- DOZO_SITE_SIGN_INS is on.

-- A site a person signed in to in a bot's browser on its computer, by registrable domain. Never a
-- cookie or any other value. A row whose person is gone stays, so their sign-in is left alone.
CREATE TABLE "dozo_site_sign_ins" (
  "id" TEXT PRIMARY KEY,
  "computerId" TEXT NOT NULL REFERENCES "computers"("id") ON DELETE CASCADE,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE,
  "userId" TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  "site" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "dozo_site_sign_ins_key"
  ON "dozo_site_sign_ins"("computerId", "botId", "site", "userId");
CREATE INDEX "dozo_site_sign_ins_botId_idx" ON "dozo_site_sign_ins"("botId");
CREATE INDEX "dozo_site_sign_ins_userId_idx" ON "dozo_site_sign_ins"("userId");

-- What that person allowed there: the bot to work on the site ('page') or to run commands beside
-- it ('command'). In their own runs an answer holds for the chat ("runId" is ''); in a run someone
-- else's text started it holds for that run only.
CREATE TABLE "dozo_site_sign_in_answers" (
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE,
  "threadId" TEXT NOT NULL REFERENCES "threads"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "site" TEXT NOT NULL,
  "allowed" TEXT NOT NULL CHECK ("allowed" IN ('page', 'command')),
  "runId" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("botId", "threadId", "userId", "site", "allowed", "runId")
);
CREATE INDEX "dozo_site_sign_in_answers_threadId_idx" ON "dozo_site_sign_in_answers"("threadId");
CREATE INDEX "dozo_site_sign_in_answers_userId_idx" ON "dozo_site_sign_in_answers"("userId");
