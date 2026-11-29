-- Additive: the previous release never reads these tables. They belong to the fork: they have no
-- model in schema.prisma and are read and written with SQL in packages/adapters/src/dozo-port-preview.ts.

-- A web server a bot runs on its computer, which the members who can see the bot may open in
-- their browser at an address of its own (the label). It lasts for one boot of the computer
-- (runningSince): a restart leaves it behind, and the bot opens the port again. Asking again on the
-- same boot keeps the label; deleting the bot or its computer takes it.
CREATE TABLE "dozo_port_previews" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE,
  "computerId" TEXT NOT NULL REFERENCES "computers"("id") ON DELETE CASCADE,
  "port" INTEGER NOT NULL CHECK ("port" BETWEEN 1024 AND 65535),
  "label" TEXT NOT NULL,
  -- Copied from the computer as it was, same type, so comparing them needs no time zone.
  "runningSince" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closedAt" TIMESTAMPTZ(3)
);

CREATE UNIQUE INDEX "dozo_port_previews_label_key" ON "dozo_port_previews"("label");
CREATE UNIQUE INDEX "dozo_port_previews_botId_port_open_key"
  ON "dozo_port_previews"("botId", "port") WHERE "closedAt" IS NULL;
CREATE INDEX "dozo_port_previews_computerId_idx" ON "dozo_port_previews"("computerId");

ALTER TABLE "dozo_port_previews" ENABLE ROW LEVEL SECURITY;
CREATE POLICY dozo_port_previews_tenant ON "dozo_port_previews"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY dozo_port_previews_system ON "dozo_port_previews"
  USING ((SELECT app_rls_bypass()));

-- One member's way into one preview, made from a single-use grant (grantNonce) and kept as the
-- SHA-256 of the cookie that carries it. Every request checks it again against the bot, the
-- computer and the membership; leaving the Space takes it. Only the server reads it.
CREATE TABLE "dozo_port_preview_sessions" (
  "tokenHash" TEXT PRIMARY KEY,
  "grantNonce" TEXT NOT NULL,
  "previewId" TEXT NOT NULL REFERENCES "dozo_port_previews"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "botGeneration" INTEGER NOT NULL,
  "computerGeneration" INTEGER NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("spaceId", "userId") REFERENCES "space_members"("spaceId", "userId") ON DELETE CASCADE
);

CREATE UNIQUE INDEX "dozo_port_preview_sessions_grantNonce_key"
  ON "dozo_port_preview_sessions"("grantNonce");
CREATE INDEX "dozo_port_preview_sessions_previewId_idx" ON "dozo_port_preview_sessions"("previewId");
CREATE INDEX "dozo_port_preview_sessions_spaceId_userId_idx"
  ON "dozo_port_preview_sessions"("spaceId", "userId");

ALTER TABLE "dozo_port_preview_sessions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY dozo_port_preview_sessions_system ON "dozo_port_preview_sessions"
  USING ((SELECT app_rls_bypass()));
