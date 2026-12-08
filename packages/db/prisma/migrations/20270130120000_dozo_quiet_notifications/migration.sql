-- Additive: the previous release never reads this table. It belongs to the fork: it has no model in
-- schema.prisma and is read and written with SQL in packages/adapters/src/dozo-quiet-hours-store.ts.
-- It holds only a choice, so no row-level policy applies.

-- What a push due inside the account's quiet hours does: "wait" for their end, or arrive at once
-- without sound ("silent"). No row means "wait". Kept apart from the ranges, so turning quiet hours
-- off and on again keeps the choice.
CREATE TABLE "dozo_quiet_notifications" (
  "userId" TEXT NOT NULL PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE,
  "mode" TEXT NOT NULL CHECK ("mode" IN ('wait', 'silent')),
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
