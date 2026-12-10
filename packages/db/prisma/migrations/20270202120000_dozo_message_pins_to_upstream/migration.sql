-- The fork's personal pins (dozo_message_pins) become upstream's chat-wide ones
-- (messages."pinnedAt", at most 20 per chat). The table stays, so the previous release keeps
-- working while both run; its pins simply move to the chat. Who pinned is lost: upstream has no
-- column for it. The deferred 20270202120100_dozo_message_pins_drop copies what the previous
-- release pins meanwhile, then drops the table.
--
-- One statement takes every pin it copies out of the table, so a pin added while it runs stays for
-- the deferred copy. A message keeps the earliest time any member pinned it ("createdAt" is a
-- timestamptz, "pinnedAt" a timestamp holding UTC). A message upstream already pinned keeps its
-- own time. A chat's pins upstream already has count first; the newest fork pins fill the rest of
-- its 20, the others are dropped. Migrations run as the table owner, which row security does not
-- limit, so every member's pins are read. Running it again changes nothing: the table is empty.

-- As upstream's 20270112000000_message_pins: a pending index build leaves the deploy's
-- connection-wide lock timeout unset.
SET LOCAL lock_timeout = '5s';

WITH "taken" AS (
  DELETE FROM "dozo_message_pins" RETURNING "threadId", "messageId", "createdAt"
),
"fork" AS (
  SELECT t."threadId", t."messageId", m."seq", MIN(t."createdAt") AT TIME ZONE 'UTC' AS "pinnedAt"
  FROM "taken" t
  JOIN "messages" m ON m."id" = t."messageId" AND m."threadId" = t."threadId"
  WHERE m."pinnedAt" IS NULL
  GROUP BY t."threadId", t."messageId", m."seq"
),
"ranked" AS (
  SELECT f.*, ROW_NUMBER() OVER (
    PARTITION BY f."threadId" ORDER BY f."pinnedAt" DESC, f."seq" DESC
  ) AS "place"
  FROM "fork" f
)
UPDATE "messages" m
SET "pinnedAt" = r."pinnedAt"
FROM "ranked" r
WHERE m."id" = r."messageId"
  AND r."place" <= 20 - (
    SELECT COUNT(*) FROM "messages" e WHERE e."threadId" = r."threadId" AND e."pinnedAt" IS NOT NULL
  );
