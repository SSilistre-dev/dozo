-- Additive: the previous release never reads these tables. They belong to the fork: they have no
-- model in schema.prisma and are read and written with SQL in packages/db/src/dozo-model-pool-store.ts.

-- A run whose every account ran out of its usage, waiting for the first to open again instead of
-- failing. The run itself is queued with its wake time (runs."wakeAt"), which is what starts it;
-- this row only says why it waits and since when, so the chat can say so and the waits can grow.
-- A run that starts again for any other reason (a new message, a changed model) leaves its row,
-- which is read only while the run's wake time is ahead.
CREATE TABLE "dozo_run_account_waits" (
  "runId" TEXT PRIMARY KEY REFERENCES "runs"("id") ON DELETE CASCADE,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL,
  "since" TIMESTAMPTZ(3) NOT NULL,
  "opensAt" TIMESTAMPTZ(3) NOT NULL,
  -- Whether a provider named the reset; else the wait is a guess that grows each time.
  "resetKnown" BOOLEAN NOT NULL
);
CREATE INDEX "dozo_run_account_waits_userId_idx" ON "dozo_run_account_waits"("userId");

ALTER TABLE "dozo_run_account_waits" ENABLE ROW LEVEL SECURITY;
CREATE POLICY dozo_run_account_waits_tenant ON "dozo_run_account_waits"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY dozo_run_account_waits_system ON "dozo_run_account_waits"
  USING ((SELECT app_rls_bypass()));

-- A person who turned the model pool off for a provider. A pool is on by default for a provider
-- the person has two or more connections of; this row keeps it off. Before this table, turning it
-- off left no trace, so it cannot tell an old "off" from never set: those people start pooled.
CREATE TABLE "dozo_model_pool_off" (
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "provider" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("userId", "provider")
);

ALTER TABLE "dozo_model_pool_off" ENABLE ROW LEVEL SECURITY;
CREATE POLICY dozo_model_pool_off_tenant ON "dozo_model_pool_off"
  USING ("userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY dozo_model_pool_off_system ON "dozo_model_pool_off"
  USING ((SELECT app_rls_bypass()));
