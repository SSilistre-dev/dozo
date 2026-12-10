-- deferred
-- The fork's personal pins are gone: 20270202120000_dozo_message_pins_to_upstream copied them into
-- upstream's messages."pinnedAt". This runs one release later, once no running release writes
-- dozo_message_pins. It first copies, by the same rules, the pins the previous release added while
-- the two ran side by side in a chat one person can read, then drops the table with its indexes and
-- row policies, and with them the pins of shared chats, which never become the chat's.

-- As upstream's 20270112000000_message_pins: a pending index build leaves the deploy's
-- connection-wide lock timeout unset.
SET LOCAL lock_timeout = '5s';

WITH "taken" AS (
  DELETE FROM "dozo_message_pins" p
  USING "threads" th
  WHERE th."id" = p."threadId"
    AND (
      th."memberUserId" IS NOT NULL
      OR (SELECT COUNT(*) FROM "space_members" sm WHERE sm."spaceId" = th."spaceId") = 1
    )
  RETURNING p."threadId", p."messageId", p."createdAt"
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

DROP TABLE "dozo_message_pins";
